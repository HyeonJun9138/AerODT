// The look of the sky, the light and the air (scene_look.js) is a set of numbers. When the weather or the
// hour of a running picture changes, by hand or once an hour on the monitoring screen, those numbers go
// over into the next ones over a little more than two seconds: rain thins out while the cloud opens, and nothing jumps.
export const DISSOLVE_S=2.4;
// Directions are not mixed: half way between two suns there is no sun. Nor is what is chosen, not measured.
const STEADY=new Set(['look','quality','sun','vector']);

export function mixLooks(from,to,t){
  if(typeof to==='number')return Number.isFinite(from)&&Number.isFinite(to)?from+(to-from)*t:to;
  if(Array.isArray(to))return to.map((value,i)=>mixLooks(from?.[i],value,t));
  if(!to||typeof to!=='object')return to;
  const mixed={};
  for(const key in to)mixed[key]=STEADY.has(key)?to[key]:mixLooks(from?.[key],to[key],t);
  return mixed;
}

// How much of a look is fog, 1 in the weather of that name.
export const fogOf=p=>p?.fog??(p?.look?.weather==='fog'?1:0);
// The share of a fog that lies in banks on the low ground (air_banks_shader.js); the even haze has the rest.
export const FOG_IN_BANKS=.38;

// A slider that is drawn along asks for another look with every step. Begun slowly each time, as between two weathers,
// the picture stood still until the hand did: what keeps its weather and its hour follows at once, a third of a second
// behind the hand, and one step runs on into the next.
const CHOSEN=['style','time','weather','season'];
const alike=(a,b)=>Boolean(a&&b)&&CHOSEN.every(key=>a[key]===b[key]||
  (key==='weather'&&b.coverage!==undefined&&[a.weather,b.weather].every(w=>['clear','fair','broken','cloudy'].includes(w))));

// The same clock drives the map, flight rooms and the Cinema preview.
export function weatherProgress(t,follows=false){
  if(t<=0)return 0;
  if(t>=1)return 1;
  return follows?(1-Math.exp(-8*t))/(1-Math.exp(-8)):t*t*(3-2*t);
}

// A function of the time in milliseconds that gives the look in between, and null once it is over.
export function dissolve(from,to,start,seconds=DISSOLVE_S){
  if(!from||from===to||!(seconds>0))return null;
  const follows=alike(from.look,to.look);
  return now=>{
    const t=Math.max(0,(now-start)/(1000*seconds)),share=weatherProgress(t,follows);
    return t<1?{...mixLooks(from,to,share),fog:mixLooks(fogOf(from),fogOf(to),share)}:null;
  };
}
