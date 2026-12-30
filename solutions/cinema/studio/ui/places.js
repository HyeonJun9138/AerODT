// Where a model is shown: one choice of a place. A place names what the stage is set to (stage_looks.js, flight_scenery.js,
// space_sets.js), so this file is the only one that knows how a place, a light and a plain ground are made of those settings.
import {LOOKS,DEFAULT_SETTINGS,lookSettings} from './stage_looks.js';
import {weatherLook} from './film_weather.js';

const PICTURES=new URL('./places/',import.meta.url).href;
export const pictureOf=id=>`${PICTURES}${id}.jpg`;

export const PLACES=Object.freeze([
  {id:'studio',label:'스튜디오'},{id:'hangar',label:'격납고'},{id:'hangar_night',label:'야간 정비'},
  {id:'apron',label:'버티포트'},{id:'city',label:'도심 상공'},{id:'neon',label:'네온 도시'},
  {id:'clouds',label:'구름 위'},{id:'tunnel',label:'빛 터널'},{id:'space',label:'우주',picture:'earth_day'},
  {id:'white',label:'흰색'},{id:'black',label:'검정'},{id:'clear',label:'투명'},
].map(Object.freeze));
const PLAIN=new Set(['white','black','clear']);
// The lights of the bare studio; a plain ground takes any light there is.
export const STUDIO_LIGHTS=Object.freeze(['studio','showroom','daylight','sunset','night']);
export const PLAIN_LIGHTS=Object.freeze([...STUDIO_LIGHTS,'hangar','hangar_night','tunnel','neon']);
export const LIGHT_NAMES=Object.freeze({studio:'기본',showroom:'쇼룸',daylight:'한낮',sunset:'노을',night:'색조명',hangar:'격납고',hangar_night:'야간 정비',tunnel:'빛 터널',neon:'네온'});
export const SPACE_NAMES=Object.freeze(Object.fromEntries(Object.entries(LOOKS).filter(([,look])=>look.space).map(([id,look])=>[id,look.label])));

export function placeOf({background,landscape,neon,look}){
  if(PLAIN.has(background))return background;
  if(landscape==='city')return neon?'neon':'city';
  if(landscape!=='studio')return landscape;
  return LOOKS[look]?.space?'space':LOOKS[look]?.set??'studio';
}
// Out in the open the hour and the weather make the light.
export const outdoors=place=>['apron','city','clouds'].includes(place);
export const plain=place=>PLAIN.has(place);

// What changes when a place is chosen. A plain ground keeps a light of the studio; the lamps of a hangar, a tunnel or
// space stay where they hang (빛 still has them for a plain ground).
export function placeSettings(place,settings){
  if(PLAIN.has(place)){
    const from=placeOf(settings),kept=PLAIN.has(from)||from==='studio';
    return {...(kept?{}:lookSettings('studio')),background:place,landscape:'studio',neon:false};
  }
  if(place==='neon')return {...weatherLook({time:'night',weather:'clear',neon:true}),landscape:'city',altitude:150};
  // The neon night is an hour of its own: the next place opens by day.
  if(outdoors(place))return {...weatherLook(settings.neon?{}:settings),landscape:place};
  if(place==='studio')return light(settings.landscape==='studio'&&STUDIO_LIGHTS.includes(settings.look)?settings.look:'studio');
  if(place==='space')return light(LOOKS[settings.look]?.space?settings.look:'earth_day');
  return light(place);
}
function light(id){
  const sky=LOOKS[id].skySet;
  return {...lookSettings(id),landscape:'studio',background:'look',...(sky?{horizon:sky.horizon,skyRoll:sky.roll}:{})};
}
// Another light in the place there is: only a studio, a plain ground and space have a choice.
export function lightSettings(id,settings){
  return plain(placeOf(settings))?{...lookSettings(id),landscape:'studio'}:light(id);
}
// The light as the place brings it, and the lens back to its first values is no part of it.
export function firstLight(settings){
  const {softness,occlusion,tone}=DEFAULT_SETTINGS,open=settings.landscape!=='studio';
  const {background,reflection,...own}=open?weatherLook(settings):lookSettings(settings.look);
  return {...own,softness,occlusion,tone};
}
