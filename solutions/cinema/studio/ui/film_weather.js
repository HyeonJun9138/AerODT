// The weather of a film, chosen in the rows every weather window has (platform/web/scene_look_settings.js): a time of day,
// a weather, and how much falls. The stage paints its own sky, so what each choice means to that sky, to the photographed
// ground, to the light on the aircraft and to what falls is worked out here once, and everything on the set asks for it.
import {SCENE_TIMES,SCENE_WEATHER,sceneLook,skyConditions,lookParameters} from '/visualization/scene_look.js';
import {mixLooks} from '/visualization/weather_change.js';
import {lookSettings} from './stage_looks.js';

// The painted sky has no layer at a height, and the photographs have the one season they were taken in: no rows for those.
export const FILM_CHOICES=Object.freeze({time:SCENE_TIMES,
  weather:Object.freeze(Object.fromEntries(Object.entries(SCENE_WEATHER).map(([id,{ceiling,storm,...weather}])=>[id,weather])))});

// Until 2026-12-30 a time of day was one of the weathers of this page: what a browser remembers from then stays what it was.
const BEFORE={sunset:{time:'sunset',weather:'clear'},night:{time:'night',weather:'clear'},neon:{time:'night',weather:'clear',neon:true}};
export function filmSettings(saved={}){
  const {weather,amount,coverage,time,neon,...rest}={...saved,...BEFORE[saved.weather]};
  const look=sceneLook({time,weather,amount,coverage});
  return {...rest,time:look.time,weather:SCENE_WEATHER[weather]?look.weather:'clear',amount:look.amount??null,coverage:look.coverage??null,neon:neon===true};
}

// Zenith, horizon and lit cloud. An open sky has the colours of its hour; a closed or murky one its own by day, and by
// the hour less light.
const OPEN={
  dawn:['#514f85','#f2b89d','#ffe5c8'],
  morning:['#3a76b4','#f0dcc6','#fff2df'],
  noon:['#2671b1','#d1ebfc','#fffdf8'],
  afternoon:['#2c6fab','#dfe8e8','#fff8eb'],
  sunset:['#413d6e','#ffad68','#ffd9b3'],
  night:['#040d1b','#223556','#425377'],
};
const NEON=['#040620','#412f65','#313367'];
const CLOSED={
  cloudy:['#637580','#cdd6d8','#f1f3f2'],
  haze:['#7f9db1','#d8dedb','#efeee8'],
  fog:['#a9b3b8','#cbd3d5','#dfe4e5'],
  rain:['#37454f','#84949d','#a8b2b8'],
  snow:['#697b8d','#bbc8d6','#eff6fa'],
};
// By night a closed sky over a city has no blue in it: the streets light it from below.
const HOUR={dawn:'#a698ab',morning:'#f6eee6',noon:'#ffffff',afternoon:'#fbf6ee',sunset:'#a98a8c',night:'#79665a'};
// The air between the camera and the city at a weather's own amount; it closes in as sight does.
const AIR={clear:.000058,fair:.000062,broken:.000074,cloudy:.000105,haze:.00026,fog:.00092,rain:.00031,snow:.00038};
const LIFT={sunset:.000077,night:.000093};

const channels=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
const hexOf=values=>'#'+values.map(value=>Math.max(0,Math.min(255,Math.round(value))).toString(16).padStart(2,'0')).join('');
export const times=(a,b)=>{const by=channels(b);return hexOf(channels(a).map((value,i)=>value*by[i]/255));};
export const between=(a,b,t)=>{const to=channels(b);return hexOf(channels(a).map((value,i)=>value+(to[i]-value)*t));};

const smooth=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);};
// A share of 1 is the amount a weather comes with; the most that can fall is 2.
const shareOf=(strength,own)=>strength<=own?strength/own:1+(strength-own)/(1-own);

export function filmWeather(settings={}){
  const {time,weather,amount,coverage,neon}=filmSettings(settings);
  const look=sceneLook({time,weather,amount,coverage}),plain=sceneLook({time,weather});
  const {precipitation:{rain,snow}}=lookParameters(look),own=lookParameters(plain).precipitation;
  const night=time==='night',closed=Object.hasOwn(CLOSED,weather),evening=time==='sunset'&&!closed;
  const fall=rain?shareOf(rain,own.rain):snow?shareOf(snow,own.snow):0,heavy=Math.max(0,fall-1);
  // A downpour is darker than steady rain, and its own water stands grey before everything; thick snow lets less light
  // through as well.
  const dark=1-(rain?.17:.1)*heavy;
  // Little rain or snow falls out of a sky that is still a pale overcast one.
  const veil=closed&&CLOSED[weather].map((colour,i)=>fall&&fall<1?between(CLOSED.cloudy[i],colour,.25+.75*fall):colour);
  let palette=neon?NEON:closed?veil.map(colour=>times(colour,HOUR[time])):OPEN[time];
  if(closed&&time==='sunset')palette=[palette[0],between(palette[1],'#c98f72',.35),palette[2]];
  if(rain&&heavy)palette=palette.map((colour,i)=>between(colour,times(['#66747f','#8f9aa1','#a4acb0'][i],HOUR[time]),.6*heavy));
  if(dark!==1)palette=palette.map(colour=>times(colour,hexOf([255*dark,255*dark,255*dark])));
  const ground=neon?'#242350':night?closed?'#3a352f':'#203552':evening?'#ffca9f':closed&&time==='sunset'?'#c9aea3':'#ffffff';
  const sight=skyConditions(plain).visibility/skyConditions(look).visibility;
  // Preset and slider share one curve, including a truly open sky at zero.
  const cover=neon?.32:skyConditions(look).coverage;
  const field=.72-.12*smooth(0,.15,cover)-.11*smooth(.15,.65,cover)-.14*smooth(.65,1,cover);
  return {time,weather,amount:look.amount??null,coverage,neon:Boolean(neon),night,evening,closed,
    palette,field:neon?.72:field,cover,
    haze:neon?.00017:Math.max(LIFT[time]??0,AIR[weather]*sight),
    ground:dark<1?times(ground,hexOf([255*dark,255*dark,255*dark])):ground,
    rain,snow,fall,
    // What lies on the ground (film_cover.js): wet, snow, heavy snow, water that stands.
    lie:[smooth(0,.36,rain),smooth(.02,.62,snow),smooth(.72,.97,snow),smooth(.65,.97,rain)],
    // The lamps of a vertiport stand lit from dusk, and by day in weather that hides the deck.
    lamps:night||Boolean(neon)||time==='sunset'||rain>0||snow>0||weather==='fog'};
}

export function blendWeather(from,to,part){
  if(part<=0)return from;
  if(part>=1)return to;
  const mood=mixLooks(from,to,part);
  mood.palette=from.palette.map((colour,i)=>between(colour,to.palette[i],part));
  mood.ground=between(from.ground,to.ground,part);
  return mood;
}

// The coloured lamps of the night look belong to the studio. Under a closed sky there is no blue light.
export function openAir({landscape,look,time,weather,neon}){
  if(landscape==='studio'||neon||!['daylight','sunset','night'].includes(look))return null;
  const under=Object.hasOwn(CLOSED,weather)&&weather!=='haze';
  if(time==='night')return under?'open_glow':'open_night';
  return under?time==='sunset'?'open_dusk':'open_cloud':null;
}

// The light on the aircraft: the look of the hour, and under a closed sky hardly any sun and a broad pale one instead.
export function weatherLook(settings){
  const {time,weather,neon,night,closed}=filmWeather(settings);
  const light=lookSettings(neon?'neon':night?'night':time==='sunset'?'sunset':'daylight');
  if(!neon){
    if(['rain','snow','cloudy','fog'].includes(weather))
      Object.assign(light,night?{key:.34,environment:light.environment*.95}:time==='sunset'?{key:.16,shadow:.2,environment:1.1}:{key:.28,shadow:.24,environment:1.75});
    else if(weather==='haze'&&!night)Object.assign(light,{key:light.key*.7,shadow:light.shadow*.7});
    else if(weather==='broken'&&closed===false&&!night)Object.assign(light,{key:light.key*.72,shadow:light.shadow*.8});
  }
  const {amount,coverage}=filmSettings(settings);
  return {...light,time,weather,amount,coverage,neon,background:'look',reflection:false,grid:false};
}
