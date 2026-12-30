// The card of wind and weather over the picture of a flight: on the map (app.js) and in the flight rooms
// (drone_studio.js), in the same corner. A press opens the window of the weather. The numbers are the simulator's own
// readings, not a report from a weather service. It is drawn by .weather-card in app_sidebar.css.
import {buildElement} from '../dom_builder.js';
import {iconNode} from './icons.js';
import {sightWords} from '../scene_look_settings.js';
const {lookStation, skyConditions} = await import(import.meta.url.startsWith('file:')
  ? '../../../visualization/web/scene_look.js' : '/visualization/scene_look.js');
const {compassName} = await import(import.meta.url.startsWith('file:') ? '../../../visualization/web/compass.js' : '/visualization/compass.js');

// The room a changing number needs: its longest form in every digit, since a phone's font need not have digits of
// one width.
const room = form => [...'0123456789'].map(digit => form.replaceAll('0', digit)).join('\n');
const BEARING_ROOM = {ko:room('북서풍 000°'), en:room('NW 000°')};

export function weatherReadout(document, open) {
  const el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
  // North stays up. The arrow shows travel, the caption names the bearing FROM.
  const arrow = el('span',{class:'drs-wind-arrow'},iconNode(document,'arrow',{size:18}));
  const dial = el('span',{class:'drs-wind-dial','aria-hidden':'true'},el('span',{text:'N'}),arrow);
  const name=el('span'), bearing=el('span'), direction=el('strong',{},name,bearing);
  const speed=el('strong',{'data-room':room('00.0 m/s')});
  const vertical=el('span',{class:'drs-draft','data-room':room('↑ 00.0')+'\n'+room('↓ 00.0')});
  const planned=el('span',{class:'drs-wind-source'});
  const weather=el('span'), visibility=el('span');
  const line=el('span',{class:'drs-air-line'},planned,direction,speed,vertical);
  const button=el('button',{type:'button',class:'weather-card drs-conditions','aria-haspopup':'dialog',onclick:open},
    dial, line,
    el('span',{class:'drs-sky-line'},weather,visibility));
  const write=(node,value)=>{if(node.textContent!==value)node.textContent=value;};
  let lastAngle, lastTitle;
  const bearingFrom=wind=>Number.isFinite(wind?.speed_mps)&&wind.speed_mps>=.05&&Number.isFinite(wind.from_deg)?
    (Math.round(wind.from_deg)%360+360)%360:null;
  function turn(wind) {
    const from=bearingFrom(wind);
    if(lastAngle===from)return;
    lastAngle=from;
    arrow.hidden=from===null;
    if(from!==null)arrow.style.transform='rotate('+((from+180)%360)+'deg)';
  }
  return {button, turn, update(wind, sky, source, language, preview=false) {
    const en=language==='en';
    const valid=Number.isFinite(wind?.speed_mps)&&wind.speed_mps>=0;
    const calm=valid&&wind.speed_mps<.05;
    const from=bearingFrom(wind);
    const up=-(wind?.ned_mps?.[2]??0);
    // A wind that changes by itself keeps the room of its longest readings (drone_studio.css), so the panel stays
    // one size. Two of them also blow up and down: there a still moment reads 0.0, or the reading would come and go.
    const kind=wind?.profile??wind?.kind??'steady', shifting=String(kind!=='steady');
    const drafty=Boolean(wind?.ned_mps)&&(kind==='turbulence'||kind==='veer');
    if(line.dataset.shifting!==shifting)line.dataset.shifting=shifting;
    const widest=BEARING_ROOM[en?'en':'ko'];
    if(direction.getAttribute('data-room')!==widest)direction.setAttribute('data-room',widest);
    write(planned,preview?(en?'Set':'설정'):'');
    write(name,calm?(en?'Calm':'무풍'):from===null?'—':compassName(from,language)+(en?'':'풍'));
    write(bearing,from===null?'':' '+String(from).padStart(3,'0')+'°');
    write(speed,(valid?wind.speed_mps.toFixed(1):'—')+' m/s');
    write(vertical,Number.isFinite(up)&&(drafty||Math.abs(up)>=.1)?(up<0?'↓ ':'↑ ')+Math.abs(up).toFixed(1):'');
    turn(wind);
    write(weather,sky.name);
    write(visibility,sky.visibility);
    const reading=direction.textContent+' '+speed.textContent+(vertical.textContent?' '+vertical.textContent+' m/s':'');
    const title=source+', '+sky.name+', '+sky.visibility+', '+reading;
    if(title!==lastTitle){
      lastTitle=title;
      button.setAttribute('aria-label',(en?'Weather and wind. ':'날씨와 바람. ')+title);
    }
    return reading;
  }};
}

export function skyReadout(look, title, language) {
  const {visibility,coverage}=skyConditions(look),sample=lookStation(look);
  const rate=sample?.rain_mm_h||sample?.snow_water_mm_h;
  const clouds=['fair','broken'].includes(look.weather)?' '+Math.round(coverage*100)+'%':'';
  return {name:title+clouds+(rate?' '+rate+' mm/h':''),
    visibility:(language==='en'?'Vis ':'시정 ')+sightWords(visibility)};
}
