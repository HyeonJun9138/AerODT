// What the map's sky, light and air look like, as the numbers the renderer needs.
// Read-only projection of a display choice or a frozen departure station.
// The renderer never writes flight conditions or advances the flight clock.
const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
const mix=(a,b,t)=>a+(b-a)*t;
const smooth=(low,high,value)=>{const t=clamp((value-low)/(high-low),0,1);return t*t*(3-2*t);};
const radians=degrees=>degrees*Math.PI/180;

export const SCENE_STYLES={realistic:{label:'사실적'},classic:{label:'기본'}};
// Where the sun stands, as a compass bearing and a height above the horizon, in the
// frame of the ground under the camera: the same afternoon wherever the map is looked at.
// Noon is the sun the photo facades were already shaded for (see building_streaming.js).
export const SCENE_TIMES={
  morning:{label:'아침',azimuth:112,elevation:18},
  noon:{label:'한낮',azimuth:200,elevation:55},
  afternoon:{label:'오후',azimuth:245,elevation:24},
  sunset:{label:'해질녘',azimuth:258,elevation:6},
  night:{label:'밤',azimuth:300,elevation:-18},
};
// Visibility is the distance at which the haze has taken all but 2% of the contrast.
// `overcast` greys the light and hides the sun; `coverage` is how much of the sky is cloud.
// Clear skips the veil, cloud mass and shadow. Fair has the same direct
// light with scattered cloud. Both keep most of the contrast at 5 km.
export const SCENE_WEATHER={
  clear:{label:'맑음',visibility:160000,coverage:0,overcast:0},
  fair:{label:'구름 조금',visibility:110000,coverage:.36,overcast:0},
  cloudy:{label:'흐림',visibility:32000,coverage:.82,overcast:1},
  haze:{label:'연무',visibility:14000,coverage:.28,overcast:.35},
  fog:{label:'저시정',visibility:2000,coverage:.92,overcast:1},
  rain:{label:'비',visibility:5200,coverage:.95,overcast:1,base:930,
    station:{version:1,temperature_c:18,pressure_hpa:998,wind_north_mps:1,wind_east_mps:-2,rain_mm_h:12,snow_water_mm_h:0}},
  snow:{label:'눈',visibility:2600,coverage:.96,overcast:1,base:790,
    station:{version:1,temperature_c:-5,pressure_hpa:1018,wind_north_mps:1,wind_east_mps:2,rain_mm_h:0,snow_water_mm_h:1.8}},
};
// What each grade of machine is asked to draw. The sheet (0 steps) is one look at the
// cloud field per sky pixel; every step is one more, through the depth of the deck.
export const SCENE_QUALITY={
  low:{label:'경량',cloudSteps:0,cloudShadows:false,skyPerFragment:false},
  medium:{label:'균형',cloudSteps:3,cloudShadows:true,skyPerFragment:true},
  high:{label:'고화질',cloudSteps:6,cloudShadows:true,skyPerFragment:true},
};
// The 화질 choice as every screen shows it: the same four words in the same order on the map,
// in the operations watch and in a flight room, so a grade means the same thing wherever it is picked.
export const QUALITY_CHOICES=Object.freeze({auto:{label:'자동'},high:{label:SCENE_QUALITY.high.label},
  medium:{label:SCENE_QUALITY.medium.label},low:{label:SCENE_QUALITY.low.label}});
// What one 화질 choice decides beside the sky's own detail (2026-12-17, the owner: "그래픽에서 이미 선택했는데 여기
// 프리셋이 또 있어? 사람이 뭐 선택하게 하지 마, 이미 시스템 내부에서 되고 있는 거잖아"): how the display's resolution
// is graded (display_resolution.js modes), what the layers may draw and keep (performance_profile.js presets) and
// the buildings' detail and memory (the building layers' quality). Nothing else chooses any of the three.
export const QUALITY_GRADES=Object.freeze({
  auto:Object.freeze({display:'auto',preset:'balanced',buildings:'balanced'}),
  high:Object.freeze({display:'sharp',preset:'quality',buildings:'wide'}),
  medium:Object.freeze({display:'auto',preset:'balanced',buildings:'balanced'}),
  low:Object.freeze({display:'efficient',preset:'fleet',buildings:'compact'}),
});
export function qualityGrade(quality){return QUALITY_GRADES[Object.hasOwn(QUALITY_GRADES,quality)?quality:'auto'];}
// Display only. Omit the default from persisted looks for older viewers.
export const SCENE_SEASONS=Object.freeze({
  auto:{label:'자동'},spring:{label:'봄'},summer:{label:'여름'},autumn:{label:'가을'},winter:{label:'겨울'},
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

export function skyConditions(look){
  const preset=SCENE_WEATHER[look.weather]??SCENE_WEATHER.fair;
  const station=departureSample(look.station)??preset.station;
  const rainRate=station?.rain_mm_h??0,snowRate=station?.snow_water_mm_h??0;
  const rain=Math.min(1,Math.sqrt(rainRate/29)),snow=Math.min(1,Math.sqrt(snowRate/3.6));
  const wind=station?[station.wind_east_mps,station.wind_north_mps]:[-4.3,-1.892];
  if(rain+snow===0)return {...(preset.station?SCENE_WEATHER.cloudy:preset),precipitation:{rain,snow,wind}};
  // Optical presets for the simulation, not measured aviation visibility.
  // Keep the cloud deck below the old fair-weather layer as intensity rises.
  const visibility=Math.round(Math.min(rain?5200*(12/rainRate)**.42:Infinity,
    snow?2600*(1.8/snowRate)**.45:Infinity,16000)/50)*50;
  const layer=snow>rain?SCENE_WEATHER.snow:SCENE_WEATHER.rain;
  return {...layer,visibility,precipitation:{rain,snow,wind}};
}
// A stored or half-given choice, made whole. Anything unknown falls back to the default,
// so an old browser preference can never leave the map without a sky.
export function sceneLook(input={}){
  const given=input&&typeof input==='object'?input:{};
  const station=departureSample(given.station);
  return {
    style:own(SCENE_STYLES,given.style)?given.style:DEFAULT_SCENE_LOOK.style,
    time:own(SCENE_TIMES,given.time)?given.time:DEFAULT_SCENE_LOOK.time,
    weather:own(SCENE_WEATHER,given.weather)?given.weather:DEFAULT_SCENE_LOOK.weather,
    quality:given.quality==='auto'||own(SCENE_QUALITY,given.quality)?given.quality:DEFAULT_SCENE_LOOK.quality,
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
  const lightColor=ramp([[-10,[.62,.72,.96]],[-3,[.72,.74,.92]],[0,[1,.78,.62]],[8,[1,.90,.80]],[20,[1,.96,.92]],[40,[1,.99,.96]]],e);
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
  const sunDisc=direct*tones.daylight;
  // Diffuse sky on shaded faces, strongest under a cloud deck. Keep the
  // night view dark. This is independent of the number of cloud samples.
  const fill=1+tones.daylight*(.55+.42*weather.overcast);
  const sunshine=tones.daylight*(1-smooth(0,.35,weather.overcast));
  return {
    look,precipitation:weather.precipitation,overcast:weather.overcast,
    photo:photoGrade(time,weather,tones.daylight),
    sun:{azimuth:time.azimuth,elevation:time.elevation,vector:localVector(time.azimuth,time.elevation)},
    light:{azimuth:light.azimuth,elevation:light.elevation,vector:localVector(light.azimuth,light.elevation),
      direct:sunDisc,fill,intensity:2*mix(.36,1,tones.daylight)*mix(1,.78,weather.overcast),color:tones.lightColor},
    haze:{visibility:weather.visibility,extinction:3.912/weather.visibility,scaleHeight:HAZE_SCALE_HEIGHT_M,
      strength:1,skyShare:.8-.22*sunshine},
    cloud:{coverage:weather.coverage,base:weather.base??mix(2100,1500,weather.overcast),thickness:mix(900,1300,weather.overcast),
      opacity:.92,shadow:.34*direct},
    sunDisc,sunGlow:mix(.25,1,direct),
    tones,
    // A low sun already colours everything it touches: the grade adds less on top of it.
    grade:{contrast:mix(1.06,1.02,weather.overcast)-.015*sunshine,exposure:mix(1.055,1,tones.daylight)+.064*sunshine,
      saturation:mix(1.08,.96,weather.overcast)*mix(.9,1,smooth(4,20,Math.abs(time.elevation))),vignette:.18-.11*sunshine},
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
  const level=parameters.haze.extinction*Math.exp(-h/parameters.haze.scaleHeight)*.79;
  // The engine multiplies what it is given by this much at this height (Fog.update).
  const engine=.001*Math.pow(Math.max(h/800000,1e-4),-.59);
  const density=clamp(level/engine,0,.02);
  return {density:Math.max(density,Number.isFinite(current.density)?current.density:0),visualDensity:0,
    fogError:Math.max(4,Number.isFinite(current.fogError)?current.fogError:4)};
}
