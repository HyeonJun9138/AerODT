// What the map's sky, light and air look like, as the numbers the renderer needs.
// Read-only projection of a display choice or a frozen departure station.
// The renderer never writes flight conditions or advances the flight clock.
import {DETAIL,SKY_GRADES} from './detail_grades.js';
const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
const mix=(a,b,t)=>a+(b-a)*t;
const smooth=(low,high,value)=>{const t=clamp((value-low)/(high-low),0,1);return t*t*(3-2*t);};
const radians=degrees=>degrees*Math.PI/180;

// Every word a person chooses from stands here once, in both languages: whoever shows a choice takes it from its table.
export const SCENE_STYLES={realistic:{label:'사실적',label_en:'Realistic'},classic:{label:'기본',label_en:'Default'}};
// Where the sun stands, as a compass bearing and a height above the horizon, in the
// frame of the ground under the camera: the same afternoon wherever the map is looked at.
// Noon is the sun of the aerial photograph itself. The shadows that lie in it over Yeouido fit the houses best with the sun
// at 168 to 174 degrees and 56 to 63 up, as in Seoul at twelve o'clock in spring; so the shadows drawn at noon fall on
// those in the picture, and nothing stands under two suns.
export const SCENE_TIMES={
  dawn:{label:'새벽',label_en:'Dawn',azimuth:91,elevation:2},
  morning:{label:'아침',label_en:'Morning',azimuth:112,elevation:18},
  noon:{label:'한낮',label_en:'Midday',azimuth:172,elevation:60},
  afternoon:{label:'오후',label_en:'Afternoon',azimuth:245,elevation:24},
  sunset:{label:'해질녘',label_en:'Dusk',azimuth:258,elevation:6},
  night:{label:'밤',label_en:'Night',azimuth:300,elevation:-18},
};
// Visibility is the distance at which the haze has taken all but 2% of the contrast.
// `overcast` greys the light and hides the sun; `coverage` is how much of the sky is cloud.
// Clear has no low cloud at all. Fair has the same direct light and as clear an air, with
// scattered heaps of cumulus. Both keep most of the contrast at 5 km.
//
// `cloud` is what the sky is painted with (cloud_shader.js): heaps of cumulus or a sheet, the
// share of the sky it takes (above 1 a sheet without a gap), base and height (m), droplets (1/m,
// how sharp an edge is), knobs (how much it boils), rags torn off under the base of a rain
// cloud, ice (fibres at nine kilometres), depth (how much darker than a dry deck it hangs), air
// (how much of the haze lies in front of it: rain and mist are thickest near the ground).
//
// What a person may set beside the weather itself belongs to that weather, and both are kept in the look
// (`amount`, `coverage`, `ceiling`) only once they are set: `falls` is what comes down, in mm/h of water, by the steps a
// slider goes through, and `ceiling` the steps of the height of the cloud over the ground, in metres. A weather
// without the one or the other has nothing of the kind to set.
// Work in tenths so the value saved from the slider is also its exact step on the next visit.
const rates=(start,end,step=1)=>Array.from({length:(end-start)/step+1},(_,i)=>(start+i*step)/10);
const FALLS={
  rain:{field:'rain_mm_h',steps:Object.freeze([...rates(5,50),...rates(55,100,5),...rates(110,300,10),
    ...rates(320,500,20),...rates(550,1000,50)])},
  snow:{field:'snow_water_mm_h',steps:Object.freeze(rates(1,150))},
};
const CEILINGS=Object.freeze(Array.from({length:46},(_,i)=>250+50*i));
export const SCENE_WEATHER={
  clear:{label:'맑음',label_en:'Clear',visibility:160000,coverage:0,overcast:0,
    cloud:{form:'heaps',share:0,base:1500,thickness:950,ice:0}},
  fair:{label:'구름',label_en:'Clouds',visibility:150000,coverage:.15,overcast:0,ceiling:CEILINGS,
    cloud:{form:'heaps',share:.115,base:1350,thickness:800,droplets:.055,ice:.28}},
  // Towers of cumulus over most of the sky, the sun between them.
  broken:{label:'구름',label_en:'Clouds',visibility:120000,coverage:.65,overcast:0,ceiling:CEILINGS,
    cloud:{form:'heaps',share:.42,base:1250,thickness:1500,droplets:.055,ice:.3}},
  cloudy:{label:'흐림',label_en:'Overcast',visibility:32000,coverage:.95,overcast:1,ceiling:CEILINGS,
    cloud:{form:'sheet',share:1.02,base:1250,thickness:650,droplets:.045,air:.6},low:'cloudy'},
  haze:{label:'연무',label_en:'Haze',visibility:14000,coverage:.45,overcast:.35,ceiling:CEILINGS,
    cloud:{form:'sheet',share:1.08,base:1700,thickness:520,droplets:.0026,ice:.16,air:.85}},
  fog:{label:'저시정',label_en:'Low visibility',visibility:2000,coverage:.92,overcast:1,
    cloud:{form:'sheet',share:1.2,base:1250,thickness:600,droplets:.03},low:'fog'},
  rain:{label:'비',label_en:'Rain',visibility:7600,coverage:1,overcast:1,ceiling:CEILINGS,falls:FALLS.rain,
    storm:{label:'뇌우',label_en:'Storm'},
    cloud:{form:'sheet',share:1.08,base:930,thickness:900,droplets:.05,knobs:1.3,rags:1,depth:.62,air:.3},low:'rain',
    station:{version:1,temperature_c:18,pressure_hpa:998,wind_north_mps:1,wind_east_mps:-2,rain_mm_h:12,snow_water_mm_h:0}},
  snow:{label:'눈',label_en:'Snow',visibility:4000,coverage:1,overcast:1,ceiling:CEILINGS,falls:FALLS.snow,
    cloud:{form:'sheet',share:1.10,base:790,thickness:700,droplets:.03,depth:-.15,air:.2},low:'snow',
    station:{version:1,temperature_c:-5,pressure_hpa:1018,wind_north_mps:1,wind_east_mps:2,rain_mm_h:0,snow_water_mm_h:1.8}},
};
// The clouds within reach of an aircraft (low_clouds.js), in metres above the ground about the eye. Torn scraps: their floor and
// thickness, the share of a level way through their middle that lies in cloud, how fast they shut (1/m). The sheet of a fog:
// how much of it there is (0..1), its top, the waves of the top, how fast it shuts. Heaps: 1 where those near the eye stand in
// the air and are not painted.
export const LOW_CLOUDS={
  none:{base:220,thickness:270,share:0,density:.046,fog:0,top:170,waves:42,mist:.0052,heaps:0},
  cloudy:{base:380,thickness:360,share:.12},
  rain:{base:220,thickness:270,share:.29},
  snow:{base:220,thickness:260,share:.29,density:.040},
  fog:{fog:1},
};
// A layer that a person hangs lower than this is met in the air. Of a sheet the torn pieces come down and grow together, and
// the closed deck over them is painted no lower than PAINTED_SHEET_M; heaps stand in the air as they are, up to HEAPS_NEAR_M.
const REACHED_M=900,PAINTED_SHEET_M=750,HEAPS_NEAR_M=7000;
function cloudHeight({cloud:{form,share,base},low:name},ceiling){
  const low={...LOW_CLOUDS.none,...LOW_CLOUDS[name]};
  if(ceiling===undefined)return {base,near:0,low};
  if(form==='heaps'){
    const near=share>0&&ceiling<REACHED_M;
    return {base:ceiling,near:near?HEAPS_NEAR_M:0,low:{...low,heaps:near?1:0}};
  }
  // Lifted, the sheet takes its scraps along; hung low it shuts more and more, but never so far that a flight sees nothing for
  // half a minute.
  const closed=.46*(1-smooth(300,REACHED_M,ceiling))*Math.min(1,share);
  return {base:Math.max(ceiling,Math.min(base,PAINTED_SHEET_M)),near:0,low:{...low,share:Math.max(low.share,closed),
    base:ceiling>base?low.base+.6*(ceiling-base):Math.max(LOW_CLOUDS.none.base,Math.min(low.base,ceiling-60)),
    thickness:low.thickness+400*closed}};
}
// What each grade of machine is asked to draw: how many texels across the painted sky is, and how
// many tiles' worth of it a picture may paint (sky_dome.js; one is some 0.4 ms of built-in graphics). The clouds are the same in every grade.
// The numbers stand with all others of a grade in detail_grades.js.
const skyOf=({picture,tiles,perPixel})=>({skyPicture:picture,skyTiles:tiles,skyPerFragment:perPixel});
export const SCENE_QUALITY={
  low:{label:'경량',label_en:'Light',...skyOf(SKY_GRADES.low)},
  medium:{label:'균형',label_en:'Balanced',...skyOf(SKY_GRADES.medium)},
  high:{label:'고화질',label_en:'High',...skyOf(SKY_GRADES.high)},
};
// The 화질 choice as every screen shows it: the same four words in the same order on the map,
// in the operations watch and in a flight room, so a grade means the same thing wherever it is picked.
export const QUALITY_CHOICES=Object.freeze({auto:{label:'자동',label_en:'Auto'},...Object.fromEntries(['high','medium','low'].map(id=>[id,{label:SCENE_QUALITY[id].label,label_en:SCENE_QUALITY[id].label_en}]))});
// What one 화질 choice decides beside the sky's own detail (2026-12-17, the owner: "그래픽에서 이미 선택했는데 여기
// 프리셋이 또 있어? 사람이 뭐 선택하게 하지 마, 이미 시스템 내부에서 되고 있는 거잖아"): how the display's resolution
// is graded (display_resolution.js modes), what the layers may draw and keep (performance_profile.js presets) and
// the buildings' detail and memory (the building layers' quality). Nothing else chooses any of the three. They are
// names of one row of detail_grades.js, which holds every number of a choice.
const graded=(row,preset,buildings)=>Object.freeze({display:row.picture.mode,preset,buildings});
export const QUALITY_GRADES=Object.freeze({
  auto:graded(DETAIL.auto,'balanced','balanced'),high:graded(DETAIL.high,'quality','wide'),
  medium:graded(DETAIL.medium,'balanced','balanced'),low:graded(DETAIL.low,'fleet','compact'),
});
export function qualityGrade(quality){return QUALITY_GRADES[Object.hasOwn(QUALITY_GRADES,quality)?quality:'auto'];}
// Display only. Omit the default from persisted looks for older viewers.
export const SCENE_SEASONS=Object.freeze({
  auto:{label:'자동',label_en:'Auto'},spring:{label:'봄',label_en:'Spring'},summer:{label:'여름',label_en:'Summer'},autumn:{label:'가을',label_en:'Autumn'},winter:{label:'겨울',label_en:'Winter'},
});
export const DEFAULT_SCENE_LOOK=Object.freeze({style:'realistic',time:'noon',weather:'fair',quality:'auto'});
// How thick the haze layer is: what is in it halves about every kilometre up.
export const HAZE_SCALE_HEIGHT_M=1400;
export const EARTH_RADIUS_M=6371000;

const own=(table,key)=>Object.hasOwn(table,key);

// Validate a saved visual sample before it can become a camera/shader input.
// The simulation separately validates the v1 contract before launching.
export function departureSample(value){
  if(value?.version!==1)return null;
  const {temperature_c,pressure_hpa,wind_north_mps,wind_east_mps,rain_mm_h,snow_water_mm_h}=value;
  if(![temperature_c,pressure_hpa,wind_north_mps,wind_east_mps,rain_mm_h,snow_water_mm_h].every(Number.isFinite)||
      temperature_c< -45||temperature_c>50||pressure_hpa<650||pressure_hpa>1080||
      Math.hypot(wind_east_mps,wind_north_mps)>12+1e-11||rain_mm_h<0||rain_mm_h>100||
      snow_water_mm_h<0||snow_water_mm_h>15)return null;
  return {version:1,temperature_c,pressure_hpa,wind_north_mps,wind_east_mps,rain_mm_h,snow_water_mm_h};
}

// A number a person set beside the weather, if this weather has it and it lies within its steps.
function setting(look,key){
  const weather=own(SCENE_WEATHER,look?.weather)?SCENE_WEATHER[look.weather]:null,value=look?.[key];
  const steps=key==='amount'?weather?.falls?.steps:weather?.ceiling;
  return steps&&Number.isFinite(value)&&value>=steps[0]&&value<=steps.at(-1)?value:null;
}
// The air at the ground a look is drawn with: a departure's own sample, or the weather's with the amount a person set.
// Null for a weather that brings neither wind nor water of its own.
export function lookStation(look){
  const sample=departureSample(look?.station),weather=SCENE_WEATHER[look?.weather];
  if(sample||!weather?.station)return sample;
  const amount=setting(look,'amount');
  return amount===null?weather.station:{...weather.station,[weather.falls.field]:amount};
}
// How strong a fall is drawn, 0 to 1. Up to the weather's own amount it grows as its square root; from there each
// doubling adds the same, up to the most there is: a downpour of 60 mm/h is not the picture of 30.
function strength(rate,knee,scale,most){
  if(rate<=knee)return Math.sqrt(rate/scale);
  return mix(Math.sqrt(knee/scale),1,clamp(Math.log(rate/knee)/Math.log(most/knee),0,1));
}
// Rendering limits for a single, continuous layer over the scene. They
// describe the simulated sky, never a correction to an observed station.
function coverFloor(look){
  if(!SCENE_WEATHER[look.weather]?.falls)return 0;
  if(look.weather==='rain'&&look.thunder===true)return 85;
  const wet=SCENE_WEATHER[look.weather],usual=wet.station[wet.falls.field];
  const rate=look.amount??usual;
  return Math.round(30+35*smooth(0,usual,rate)+20*smooth(usual*2.5,usual*5,rate));
}

// The wind (m/s to the east, to the north) of a sky that was chosen and not measured: from the west, light, as a test
// flight starts with. The cones on the roofs point the same way on both pages. A flight's own wind and the measured one of
// the live watch are given with the look (`station`, `observedWind`).
export const CHOSEN_WIND=Object.freeze([3,0]);

// A percentage describes the sky seen from below. The horizontal footprint of deep clouds
// is smaller: an oblique ray also meets their sides. Keep the old fair and broken anchors.
function skyCover(weather,percent){
  if(!Number.isFinite(percent)||percent<0||percent>100)return weather;
  const coverage=percent/100,original=weather.coverage;
  if(coverage===original)return weather;
  const {precipitation}=weather;
  const dry=weather.cloud.form==='heaps'||weather.low==='cloudy';
  if(dry){
    const rise=smooth(.15,.65,coverage),closed=smooth(.65,.97,coverage);
    const source=coverage>=.9?SCENE_WEATHER.cloudy:SCENE_WEATHER.fair;
    const share=coverage<=.15?coverage*.115/.15:coverage<=.65?.115+.61*(coverage-.15):.42+.86*(coverage-.65);
    const cloud={...source.cloud,share:coverage>=.9?mix(.85,1.06,(coverage-.9)*10):share,
      base:weather.cloud.base,thickness:mix(mix(800,1500,rise),650,closed),
      ice:mix(.28,.30,rise)*(1-closed)*smooth(0,.15,coverage)};
    return {...source,cloud,precipitation,coverage,overcast:closed,
      visibility:Math.round(mix(mix(160000,150000,smooth(0,.15,coverage)),120000,rise)*(1-closed)+32000*closed)};
  }
  // Keep the ground layer when the user opens gaps in the sheet overhead.
  const ratio=Math.min(1,coverage/original);
  return {...weather,coverage,overcast:weather.overcast*(.42+.58*ratio),
    cloud:{...weather.cloud,share:coverage===0?0:mix(.15,weather.cloud.share,ratio),ice:(weather.cloud.ice??0)*ratio}};
}

export function skyConditions(look){
  const base=skyCover(conditionsOf(look),look.coverage);
  const layer=look.mist==='fog'||look.mist==='haze'?SCENE_WEATHER[look.mist]:null;
  if(!layer)return base;
  return {...base,visibility:Math.min(base.visibility,layer.visibility),
    overcast:Math.max(base.overcast,layer.overcast*.65),groundFog:look.mist==='fog'};
}
function conditionsOf(look){
  const preset=SCENE_WEATHER[look.weather]??SCENE_WEATHER.fair;
  const station=lookStation(look);
  const rainRate=station?.rain_mm_h??0,snowRate=station?.snow_water_mm_h??0;
  const rain=strength(rainRate,12,29,100),snow=strength(snowRate,1.8,3.6,15);
  const wind=station?[station.wind_east_mps,station.wind_north_mps]:[...CHOSEN_WIND];
  if(rain+snow===0)return {...(preset.station?SCENE_WEATHER.cloudy:preset),precipitation:{rain,snow,wind}};
  // Optical presets for the simulation, not measured aviation visibility. What drops take of the light grows with their
  // amount to the power of .63 (Atlas 1953); below the weather's own amount the mist of a light rain takes its part.
  // Keep the cloud deck below the old fair-weather layer as intensity rises.
  const visibility=Math.round(Math.min(rain?SCENE_WEATHER.rain.visibility*(12/rainRate)**(rainRate>12?.63:.42):Infinity,
    snow?SCENE_WEATHER.snow.visibility*(1.8/snowRate)**(snowRate>1.8?.63:.45):Infinity,16000)/50)*50;
  const layer=snow>rain?SCENE_WEATHER.snow:SCENE_WEATHER.rain;
  if(look.weather==='rain'&&look.thunder===true&&rain>0&&!snow){
    return {...layer,visibility:Math.min(visibility,8500),
      cloud:{...layer.cloud,thickness:2350,knobs:1.65,depth:.85},
      precipitation:{rain,snow,wind,thunder:.4+.6*rain}};
  }
  return {...layer,visibility,precipitation:{rain,snow,wind}};
}
// A stored or half-given choice, made whole. Anything unknown falls back to the default,
// so an old browser preference can never leave the map without a sky.
export function sceneLook(input={}){
  const given=input&&typeof input==='object'?input:{};
  const station=departureSample(given.station);
  const weather=own(SCENE_WEATHER,given.weather)?given.weather:DEFAULT_SCENE_LOOK.weather;
  const amount=setting({...given,weather},'amount'),ceiling=setting({...given,weather},'ceiling');
  return {
    style:own(SCENE_STYLES,given.style)?given.style:DEFAULT_SCENE_LOOK.style,
    time:own(SCENE_TIMES,given.time)?given.time:DEFAULT_SCENE_LOOK.time,
    weather,
    quality:given.quality==='auto'||own(SCENE_QUALITY,given.quality)?given.quality:DEFAULT_SCENE_LOOK.quality,
    // Water in mm/h, cover in percent and height above ground in metres. A preset supplies omitted values.
    ...(amount===null?{}:{amount}),
    ...(Number.isFinite(given.coverage)&&given.coverage>=0&&given.coverage<=100?
      {coverage:Math.max(station||given.observedWind?0:coverFloor({weather,amount,thunder:given.thunder}),Math.round(given.coverage))}:{}),
    ...(weather==='rain'&&given.thunder===true&&(!station||station.rain_mm_h>0&&!station.snow_water_mm_h)?{thunder:true}:{}),
    ...(given.mist==='haze'||given.mist==='fog'?{mist:given.mist}:{}),
    ...(ceiling===null?{}:{ceiling}),
    ...(station?{station}:{}),
    ...(given.season!=='auto'&&own(SCENE_SEASONS,given.season)?{season:given.season}:{}),
    ...(given.softEdges===false?{softEdges:false}:{}),
  };
}
// `auto` is settled by whoever knows the machine; anything else is what was asked for.
export function sceneQuality(quality,fallback='medium'){
  return SCENE_QUALITY[own(SCENE_QUALITY,quality)?quality:own(SCENE_QUALITY,fallback)?fallback:'medium'];
}

// A direction given as bearing and height, in east/north/up of the ground it is seen from.
export function localVector(azimuth,elevation){
  const a=radians(azimuth),e=radians(elevation);
  return [Math.cos(e)*Math.sin(a),Math.cos(e)*Math.cos(a),Math.sin(e)];
}
// Where the light that shades the ground comes from. By day it is the sun, held a few
// degrees up so a sunset still shades hills instead of blacking them out. Once the sun
// is down the ground is lit by the sky and the moon: from high up, on the other side.
export function lightPlace(azimuth,elevation){
  const night=1-smooth(-5,1,elevation);
  return {azimuth:azimuth+night*108,elevation:mix(Math.max(elevation,7),52,night),night};
}

function ramp(stops,x){
  if(x<=stops[0][0])return [...stops[0][1]];
  for(let i=1;i<stops.length;i++){
    if(x>stops[i][0])continue;
    const t=(x-stops[i-1][0])/(stops[i][0]-stops[i-1][0]);
    return stops[i][1].map((value,k)=>mix(stops[i-1][1][k],value,t));
  }
  return [...stops.at(-1)[1]];
}
const luminance=([r,g,b])=>.2126*r+.7152*g+.0722*b;
const grey=(colour,amount,level=1)=>colour.map(value=>mix(value,luminance(colour)*level,amount));

// The colours of the air for a sun height: what distance fades into, what the haze looks
// like towards the sun, the lit and shaded sides of cloud, the sun itself and the light
// it throws. Under an overcast everything is pulled towards the grey of the cloud.
export function skyTones(elevation,overcast=0){
  const e=Number.isFinite(elevation)?elevation:55,o=clamp(Number.isFinite(overcast)?overcast:0,0,1);
  const horizon=ramp([[-12,[.05,.065,.10]],[-4,[.20,.21,.30]],[0,[.72,.56,.47]],[6,[.86,.75,.65]],[16,[.83,.86,.90]],[40,[.80,.87,.94]]],e);
  const sun=ramp([[-12,[.04,.05,.09]],[-4,[.40,.27,.26]],[0,[.98,.56,.32]],[6,[1,.76,.54]],[16,[1,.93,.80]],[40,[1,.97,.90]]],e);
  const cloudLit=ramp([[-12,[.07,.08,.11]],[-4,[.36,.30,.36]],[0,[.98,.68,.50]],[6,[1,.85,.70]],[16,[1,.97,.93]],[40,[1,.99,.97]]],e);
  const cloudShade=ramp([[-12,[.03,.035,.05]],[-4,[.14,.14,.20]],[0,[.40,.34,.42]],[6,[.50,.48,.56]],[16,[.60,.64,.72]],[40,[.64,.69,.77]]],e);
  const sunColor=ramp([[-6,[0,0,0]],[0,[1,.48,.22]],[6,[1,.74,.48]],[16,[1,.92,.78]],[40,[1,.97,.90]]],e);
  const lightColor=ramp([[-10,[.62,.61,.60]],[-3,[.72,.70,.76]],[0,[1,.78,.62]],[8,[1,.90,.80]],[20,[1,.96,.92]],[40,[1,.99,.96]]],e);
  return {
    horizon:grey(horizon,o*.75,.96),sun:grey(sun,o*.85,.94),
    cloudLit:grey(cloudLit,o*.8,.86),cloudShade:grey(cloudShade,o*.7,.9),
    sunColor,lightColor:grey(lightColor,o*.7),
    daylight:smooth(-6,8,e),
  };
}

// Source images already include the acquisition day's shadows. Preserve
// highlights in sunshine, soften baked shadows under cloud and take the
// green cast out of grass and rooftops at blue hour. These are Cesium
// layer multipliers, never edits to bytes or new provider variants.
// Keep the same set of non-default operations in every weather and no
// gamma operation, so changing the station does not relink terrain.
function photoGrade(time,weather,daylight){
  const {overcast,precipitation:{rain,snow}}=weather;
  const night=1-daylight,low=(1-smooth(6,28,time.elevation))*daylight;
  const sunshine=(1-overcast)*daylight;
  return {
    brightness:clamp(.985+.046*sunshine-.043*night-.015*overcast-.037*rain+.023*snow,.86,1.04),
    contrast:1.044-.078*overcast-.017*night-.023*snow-.012*low,
    saturation:clamp(.953+.025*sunshine-.116*overcast-.18*night-.027*low-.045*rain-.21*snow,.5,.986),
    gamma:1,
  };
}

// What the light in the open is made of. The higher the sun, the more of the light on level ground is its own; a wall that
// faces a low sun still gets nearly all of its light from it. Under cloud there is only the sky's. A shadow leaves the
// sky's part (sun_shade_shader.js): deep and slightly blue at noon, faint on the ground and strong on walls at sunset.
function lightShares(elevation,overcast,daylight){
  const rise=Math.sin(radians(Math.max(elevation,2))),direct=(1-overcast*.85)**2;
  const beam=1.25*Math.exp(-.17/(rise+.03))*direct,sky=(.10+.06*rise)*(1+1.2*overcast);
  const across=beam*Math.sqrt(1-rise*rise)*.9;
  return {ground:beam*rise/(beam*rise+sky),wall:across/(across+.6*sky),strength:daylight,
    sun:ramp([[0,[1,.62,.38]],[6,[1,.76,.52]],[16,[1,.91,.78]],[40,[1,.97,.90]]],elevation),
    sky:ramp([[0,[.76,.86,1.16]],[16,[.75,.89,1.18]],[40,[.77,.92,1.18]]],elevation),
    // The golden hour, all of it at six degrees, some of it in the morning and the late afternoon, nothing under cloud: how
    // much of it there is, the light of its sun and of its sky at a brightness of one, and how squarely the sun meets level ground.
    low:Math.min(1,1.06*(1-smooth(7,36,elevation))*direct*daylight),level:rise,
    lowSun:ramp([[2,[1.64,.865,.42]],[6,[1.62,.875,.42]],[18,[1.20,.975,.68]],[40,[1.04,.99,.90]]],elevation),
    lowSky:ramp([[2,[.90,.93,1.62]],[6,[.89,.965,1.44]],[18,[.82,.99,1.32]],[40,[.80,1,1.30]]],elevation)};
}

// Everything the renderer is told for a look, in one place.
export function lookParameters(input,tier='medium'){
  const look=sceneLook(input),time=SCENE_TIMES[look.time],weather=skyConditions(look);
  // Transient map observation only. Do not persist it or relax departureSample.
  const wind=input?.observedWind;
  if(Array.isArray(wind)&&wind.length===2&&wind.every(Number.isFinite)&&Math.hypot(...wind)<=150)
    weather.precipitation.wind=[...wind];
  const quality=sceneQuality(look.quality==='auto'?tier:look.quality,tier);
  const tones=skyTones(time.elevation,weather.overcast);
  const light=lightPlace(time.azimuth,time.elevation);
  // An overcast takes the direct sun away: dimmer, and flatter because it comes from everywhere.
  const direct=1-weather.overcast*.85;
  const sunDisc=direct*tones.daylight,shade=lightShares(time.elevation,weather.overcast,tones.daylight);
  // Diffuse sky on shaded faces, strongest under a cloud deck. Keep the
  // night view dark. This is independent of the number of cloud samples.
  const fill=1+tones.daylight*(.55+.42*weather.overcast);
  const sunshine=tones.daylight*(1-smooth(0,.35,weather.overcast));
  // The cloud of a downpour is kilometres thick: from a steady rain on, the day under it goes darker with every step.
  const {rain,snow}=weather.precipitation,heavy=smooth(.62,1,rain),gloom=1-tones.daylight*(.30*heavy+.08*smooth(.70,1,snow));
  for(const key of ['horizon','sun','cloudLit','cloudShade'])tones[key]=tones[key].map(value=>value*gloom);
  const {form,share,thickness,droplets=.05,knobs=1,rags=0,ice=0,depth=0,air=1}=weather.cloud;
  const height=cloudHeight(weather,look.ceiling);
  if(weather.groundFog)height.low={...height.low,...LOW_CLOUDS.fog};
  if(look.coverage!==undefined&&height.low.share>0){
    height.low.share*=smooth(0,.92,weather.coverage);
  }
  return {
    look,precipitation:weather.precipitation,overcast:weather.overcast,
    photo:photoGrade(time,weather,tones.daylight),
    sun:{azimuth:time.azimuth,elevation:time.elevation,vector:localVector(time.azimuth,time.elevation)},
    light:{azimuth:light.azimuth,elevation:light.elevation,vector:localVector(light.azimuth,light.elevation),
      direct:sunDisc,fill,intensity:2*mix(.36,1,tones.daylight)*mix(1,.78,weather.overcast)*gloom,color:tones.lightColor},
    haze:{visibility:weather.visibility,extinction:3.912/weather.visibility,scaleHeight:HAZE_SCALE_HEIGHT_M,
      strength:1},
    cloud:{coverage:weather.coverage,thickness,opacity:.92,shadow:.34*direct,
      form,share,droplets,knobs,rags,ice,air,depth:depth*(depth>0?mix(.55,1,rain)+1.15*heavy:1),
      ...height},
    sunDisc,sunGlow:mix(.25,1,direct),
    shade,
    tones,
    // Contrast is how much of the camera's curve is taken (1 none): most in the sun, little under cloud. The photographs
    // were taken for a map and are dark for a view: the exposure brings asphalt and walls to what a camera gives them.
    grade:{contrast:1.12+.16*sunshine-.03*weather.overcast,exposure:(1.04+(.16+.09*sunshine)*tones.daylight)*gloom,
      saturation:mix(1.04,.95,weather.overcast)*mix(.94,1,smooth(4,20,Math.abs(time.elevation)))+.11*shade.low,vignette:.16-.09*sunshine},
    // Photographs of the ground already carry their own light: shown as they are, lifted a touch.
    imagery:{brightness:1,contrast:1.02,saturation:1.05,gamma:1},
    // The share of light a slope turned away from the sun still gets. More at low sun and
    // under cloud, where most of the light is the sky's.
    terrain:{vertexShadowDarkness:clamp(mix(.62,.30,smooth(2,22,time.elevation))+weather.overcast*.25,.3,.8)},
    quality,
  };
}

// How much of a view the haze has taken between an eye at one height and a point at
// another, `distance` metres away: 0 clear, 1 gone. The same sum the shader does.
export function hazeAmount({distance,eyeHeight=0,targetHeight=eyeHeight,extinction,scaleHeight=HAZE_SCALE_HEIGHT_M}){
  if(!(distance>0)||!(extinction>0))return 0;
  const e0=Math.exp(-Math.max(eyeHeight,0)/scaleHeight),e1=Math.exp(-Math.max(targetHeight,0)/scaleHeight);
  const rise=targetHeight-eyeHeight;
  const mean=Math.abs(rise)<1?e0:scaleHeight*(e0-e1)/rise;
  return 1-Math.exp(-extinction*distance*mean);
}
// From high over the map rain and snow are a layer far below the eye, and what lies under it is what the map is for:
// however hard it falls, that layer takes no more of the ground from up there than steady rain does. (At 60 mm/h of rain
// or 10 of snow the map was a pale sheet with lines on it from 2 km up.) The routes are flown below where this begins.
const STEADY_FALL=3.912/7600;
export function extinctionFrom({haze,precipitation:{rain,snow}},height){
  const own=haze.extinction;
  if(!(own>STEADY_FALL))return own;
  return own+(STEADY_FALL-own)*smooth(900,3000,Number.isFinite(height)?height:0)*Math.min(1,8*(rain+snow));
}
// How far a level look reaches before the haze has taken `share` of it.
export function hazeReach(visibility,eyeHeight=0,share=.9,scaleHeight=HAZE_SCALE_HEIGHT_M){
  const extinction=3.912/visibility*Math.exp(-Math.max(eyeHeight,0)/scaleHeight);
  return -Math.log(1-clamp(share,0,.999))/extinction;
}
// How far along the ground an eye at `eyeHeight` sees before the haze has taken `share`
// of it: the look goes down through the thicker air near the ground, so it is shorter
// than a level one from the same height.
export function groundHazeReach(visibility,eyeHeight=0,share=.9,scaleHeight=HAZE_SCALE_HEIGHT_M){
  if(!(visibility>0))return Infinity;
  const h=Math.max(eyeHeight,0),mean=h<1?1:scaleHeight*(1-Math.exp(-h/scaleHeight))/h;
  return -Math.log(1-clamp(share,0,.999))/(3.912/visibility*mean);
}
// The map's own distance fog is kept for what it loads, not for what it shows: ground
// the haze has hidden is asked for coarsely. This is the density that makes the engine's
// own measure agree with the haze at camera height, never thinner than the map already
// had it, and its drawing switched off because the pass draws the air instead.
export function terrainFog(parameters,height,current={}){
  const h=Math.max(1,Number.isFinite(height)?height:0);
  const level=extinctionFrom(parameters,h)*Math.exp(-h/parameters.haze.scaleHeight)*.79;
  // The engine multiplies what it is given by this much at this height (Fog.update).
  const engine=.001*Math.pow(Math.max(h/800000,1e-4),-.59);
  const density=clamp(level/engine,0,.02);
  return {density:Math.max(density,Number.isFinite(current.density)?current.density:0),visualDensity:0,
    fogError:Math.max(4,Number.isFinite(current.fogError)?current.fogError:4)};
}
