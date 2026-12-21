// Shared by the drone flight room and the KP-2 test room. All numbers in
// the corner are simulator readings, not a report from a weather service.
import {buildElement} from '../../../../platform/web/dom_builder.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';
import {QUALITY_CHOICES, SCENE_WEATHER, skyConditions, departureSample} from '/visualization/scene_look.js';
import {compassName} from '/visualization/drone_windsock.js';

// The flight rooms show the map's own 화질 choice (scene_look.js QUALITY_CHOICES): one list of words for every mode.
export const FLIGHT_QUALITY = QUALITY_CHOICES;

// A wet preset starts at the map's rate. A custom rate belongs to this
// view only. A change of sky must not carry rain into snow or a clear day.
export function precipitationSetting(document, language) {
  const en = language === 'en';
  const el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
  let rate, refresh, current;
  const units = el('span', {text:'mm/h'});
  const title = el('span');
  const input = el('input', {type:'number', class:'drs-rain-rate', min:.1, step:.1, inputmode:'decimal'});
  const slider = el('input', {type:'range', min:.1, step:.1});
  const row = el('div', {class:'drs-precipitation'}, title, slider, input, units);
  const field = key => key === 'snow' ? 'snow_water_mm_h' : 'rain_mm_h';
  function amount(value) {
    const preset = SCENE_WEATHER[value.weather]?.station;
    return rate ?? preset?.[field(value.weather)];
  }
  function change(control) {
    const value = Number(control.value);
    if (Number.isFinite(value) && value >= .1 && value <= Number(control.max)) {
      rate = Math.round(value * 10) / 10;
      refresh();
    } else input.value = String(amount(current));
  }
  input.onchange = () => change(input);
  slider.oninput = () => change(slider);
  return {
    row, note:en?'Visual precipitation':'강수는 화면에만 적용', conditions:skyConditions,
    attach(_, redraw) {refresh=redraw;},
    select() {rate=undefined;}, onChange() {},
    visual(value) {
      const preset = SCENE_WEATHER[value.weather]?.station;
      if (!preset) return value;
      return {...value, station:departureSample({...preset,[field(value.weather)]:amount(value)})};
    },
    paint(value) {
      current=value;
      row.hidden=!SCENE_WEATHER[value.weather]?.station;
      if (row.hidden) return;
      const snow=value.weather==='snow';
      title.textContent=snow ? (en?'Snow (water equivalent)':'강설량 (물 환산)') : (en?'Rainfall':'강우량');
      for (const control of [input,slider]) {
        control.max=snow?'15':'100';
        control.value=String(amount(value));
        control.setAttribute('aria-label',title.textContent+' (mm/h)');
      }
    },
  };
}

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
  const button=el('button',{type:'button',class:'drs-glass drs-conditions','aria-haspopup':'dialog',onclick:open},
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
    const title=source+' · '+sky.name+' · '+sky.visibility+' · '+reading;
    if(title!==lastTitle){
      lastTitle=title;
      button.setAttribute('aria-label',(en?'Weather and wind. ':'날씨와 바람. ')+title);
    }
    return reading;
  }};
}

export function skyReadout(look, title, language) {
  const {visibility}=skyConditions(look);
  const sample=look.station??SCENE_WEATHER[look.weather]?.station;
  const rate=sample?.rain_mm_h||sample?.snow_water_mm_h;
  return {name:title+(rate?' '+rate+' mm/h':''),
    visibility:(language==='en'?'Vis ':'시정 ')+(visibility<1000?visibility+' m':visibility/1000+' km')};
}
