// The wind a flight starts in: one table of strengths and directions, one row that sets it and one way to say it, for 자유
// 비행, 동시 접속 비행, 계획 비행 and the departures' 출발 기상 (2026-12-30: four pages had four rows, four lists and
// two starts for the same thing). What was chosen is kept with everything else that is (view_settings.js `wind`).
import {buildElement} from './dom_builder.js';

export const WIND_STRENGTHS=Object.freeze([['calm',0,'무풍','Calm'],['light',3,'약함','Light'],['moderate',6,'보통','Moderate'],['strong',9,'강함','Strong']]
  .map(([id,mps,ko,en])=>Object.freeze({id,mps,ko,en})));
// Where the wind comes from.
export const WIND_FROM=Object.freeze([[0,'북풍','North'],[45,'북동풍','Northeast'],[90,'동풍','East'],[135,'남동풍','Southeast'],
  [180,'남풍','South'],[225,'남서풍','Southwest'],[270,'서풍','West'],[315,'북서풍','Northwest']].map(Object.freeze));
// The departure controls shared by hand-flown air taxis and planned flights.
export const FLIGHT_WIND_PROFILES=Object.freeze(['steady','gust','veer','natural']);
export const WIND_KINDS=Object.freeze([['steady','일정풍','Steady wind'],['gust','돌풍','Gusts'],['veer','풍향 변화와 상하 돌풍','Veering & vertical gusts'],
  ['natural','자연풍','Natural wind'],['turbulence','난류','Turbulence']].map(Object.freeze));
const INTENSITIES=[['light','약한 난류','Light turbulence'],['moderate','보통 난류','Moderate turbulence'],['severe','강한 난류','Severe turbulence']];
// Until somebody chooses: an air taxi leaves in still air, a small drone in the light wind of its field.
export const START_WIND=Object.freeze({aam:0,drone:3,from:270});
// How far a gust goes over the wind it is of.
export const GUST_PEAK=1.5;

// The flight checks the resultant against 12 m/s with a 1e-11 tolerance.
const component=value=>Number(value.toFixed(12))+0;
const round=value=>Number(value.toFixed(6))+0;
const turn=value=>((Number(value)%360)+360)%360;
export const windName=(from,language='ko')=>WIND_FROM[Math.round(turn(from)/45)%8][language==='en'?2:1];
// 무풍, or 서풍 3 m/s.
export function windWords({speed,from,randomFrom},language='ko'){
  if(!(speed>0))return language==='en'?'Calm':'무풍';
  const label=randomFrom?(language==='en'?'Random':'랜덤'):windName(from,language)+(language==='en'?' wind':'');
  return label+' '+Number(speed.toFixed(1))+' m/s';
}
// What is in force: the choice where there is one, else the start of what flies.
export const windOf=(chosen,{aam=true,from=START_WIND.from,max=15}={})=>
  ({speed:Math.min(max,chosen?.speed??(aam?START_WIND.aam:START_WIND.drone)),from:turn(chosen?.from??from),kind:chosen?.kind??'steady'});
// The air's own velocity, east and north, and back.
export const windVector=({speed,from})=>{
  const toward=turn(from)*Math.PI/180;
  return {east:component(-Math.sin(toward)*speed),north:component(-Math.cos(toward)*speed)};
};
export function windOfVector({east,north},from=0){
  const speed=Math.hypot(east,north);
  return {speed:round(speed),from:speed<1e-7?from:turn(Math.atan2(-east,-north)*180/Math.PI)};
}
// The weather a flight is flown in: standard air with the chosen wind, or none at all. A calm flight carries no weather,
// so it is the very plan it was before the wind could be chosen.
export function windRecord({speed,from}){
  if(!(speed>0))return undefined;
  const {east,north}=windVector({speed,from});
  return {version:1,temperature_c:15,pressure_hpa:1013.25,wind_east_mps:east,wind_north_mps:north,rain_mm_h:0,snow_water_mm_h:0};
}

// The row: how strong, where from, both as exact numbers, and how it changes where the flight model knows that (`kinds`,
// ids of WIND_KINDS). `change` is told what a person sets, as {speed}, {from}, {randomFrom}, {kind} or {intensity}; `paint` shows a wind.
// It says its own English (setLanguage), so that the strengths are the same words on every page.
export function windRow({document,language='ko',id=name=>'wind-'+name,max=15,kinds=[],intensity=false,randomAtStart=false,change=()=>{}}){
  const said=[],el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  const say=(ko,english)=>language==='en'?english:ko;
  // The words of a node, or of one of its attributes, in both languages.
  const word=(node,ko,english,...names)=>{said.push([node,ko,english,names]);return node;};
  let shown={speed:0,from:START_WIND.from,kind:'steady'},state={};
  const strengths=WIND_STRENGTHS.map(({id,mps,ko,en})=>word(word(el('button',{type:'button','data-wind-speed':id,onclick:()=>change({speed:mps})}),ko,en),
    ko+', '+mps+' m/s',en+', '+mps+' m/s','title','aria-label'));
  const options=rows=>rows.map(([value,ko,english])=>word(el('option',{value:String(value)}),ko,english));
  const custom=el('option',{});custom.hidden=true;
  const random=randomAtStart?word(el('option',{value:'random'}),'랜덤 (출발 시 결정)','Random at departure'):null;
  const from=word(el('select',{id:id('from'),class:'adt-select adt-select--s',onchange:()=>{
    change(from.value==='random'?{randomFrom:true}:{from:Number(from.value)});
  }},...options(WIND_FROM),random,custom),'바람이 불어오는 방향','Wind from','aria-label');
  const number=(ko,english,unit,limit,key)=>{
    const input=word(el('input',{type:'number',min:0,max:limit,step:'any',inputmode:'decimal','data-wind-number':key,onchange:()=>{
      const next=Number(input.value),upper=key==='speed'?state.limit:limit;
      if(String(input.value).trim()!==''&&Number.isFinite(next)&&next>=0&&next<=upper)change({[key]:key==='from'?next%360:next});
      else paint();
    }}),ko,english,'aria-label');
    return [input,el('label',{class:'wind-setting__number wind-setting__number--'+key},input,el('span',{text:unit}))];
  };
  const [speed,speedBox]=number('풍속 (m/s)','Wind speed (m/s)','m/s',max,'speed');
  const [bearing,bearingBox]=number('풍향 (도)','Wind from (degrees)','°',360,'from');
  const known=WIND_KINDS.filter(([kind])=>kinds.includes(kind));
  const kind=known.length?word(el('select',{id:id('kind'),class:'adt-select adt-select--s',onchange:()=>change({kind:kind.value})},
    ...known.map(([value])=>el('option',{value}))),'바람 변화','Wind profile','aria-label'):null;
  const force=intensity?word(el('select',{class:'adt-select adt-select--s',onchange:()=>change({intensity:force.value})},...options(INTENSITIES)),
    '난류 강도','Turbulence intensity','aria-label'):null;
  // The four strengths and the eight directions are the choice; the numbers wait folded under them.
  const exactRow=el('details',{class:'wind-setting__exact'},word(el('summary',{}),'숫자로 입력','Exact numbers'),el('div',{class:'wind-setting__line'},speedBox,bearingBox));
  const line=el('div',{class:'wind-setting__line'},from),note=el('span',{class:'wind-setting__why'});
  const speedLabel=word(el('span',{class:'scene-row-label wind-setting__live'}),'풍속','Speed');
  const directionLabel=word(el('label',{class:'scene-row-label wind-setting__live',for:id('from')}),'풍향','From');
  const profileLabel=word(el('label',{class:'scene-row-label wind-setting__live',for:id('kind')}),'변화','Pattern');
  const row=el('div',{class:'wind-setting','data-wind':'','data-language':'keep'},word(el('span',{class:'scene-row-label wind-setting__title'}),'바람','Wind'),speedLabel,
    word(el('div',{class:'adt-seg',role:'group'},...strengths),'풍속','Wind speed','aria-label'),
    directionLabel,line,note,kind?profileLabel:null,
    kind?el('div',{class:'wind-setting__line'},kind,force):null,exactRow);
  function paint(next=shown,{held=false,why='',limit=max}=state){
    shown=next;state={held,why,limit};speed.max=String(limit);
    const calm=!(next.speed>0);
    for(const [index,button] of strengths.entries()){
      button.setAttribute('aria-pressed',String(Math.abs(WIND_STRENGTHS[index].mps-next.speed)<1e-6));
      button.disabled=held;
    }
    const picking=Boolean(random&&next.randomFrom&&!calm);
    if(!picking&&!WIND_FROM.some(([value])=>value===next.from)){
      custom.value=String(next.from);custom.textContent=windName(next.from,language)+' '+Number(next.from.toFixed(1))+'°';
    }
    from.value=picking?'random':String(next.from);
    speed.value=String(Number(next.speed.toFixed(2)));bearing.value=picking?'':String(Number(next.from.toFixed(1)));
    bearing.placeholder=picking?say('랜덤','Random'):'';
    // Still air comes from nowhere.
    from.disabled=bearing.disabled=held||calm;speed.disabled=held;
    from.title=bearing.title=held?why:calm?say('무풍','Calm'):'';
    if(kind){
      kind.value=next.kind??'steady';kind.disabled=held;
      // A gust says how far it goes.
      for(const [index,[value,ko,english]] of known.entries()){
        const text=say(ko,english)+(!calm&&(value==='gust'||value==='veer')?', '+say('최대 ','up to ')+Number((next.speed*GUST_PEAK).toFixed(2))+' m/s':'');
        const option=kind.children[index];
        if(option.textContent!==text)option.textContent=text;
      }
    }
    if(force){force.value=next.intensity??'moderate';force.hidden=next.kind!=='turbulence';}
    // Where the wind cannot be chosen, why stands in place of the numbers.
    note.textContent=why;note.hidden=!why;line.hidden=exactRow.hidden=Boolean(why);
  }
  function setLanguage(next){
    language=next;
    for(const [node,ko,english,names] of said){
      const text=say(ko,english);
      if(!names.length)node.textContent=text;else for(const name of names)node.setAttribute(name,text);
    }
    paint();
  }
  setLanguage(language);
  return {row,paint,setLanguage,strengths,from,speed,bearing,kind,intensity:force,get value(){return {...shown};}};
}
