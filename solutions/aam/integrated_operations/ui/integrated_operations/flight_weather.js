// The weather editor owns a launch request, never the in-flight sample.
// What reaches the flight dynamics has numbers of its own, and they are in force only once a person says so, with the
// switch or by typing one of them: choosing a weather, an amount or a remembered sky for the picture never changes the
// next mission. The switch takes over what is shown; from then on the rows above it set the departure's weather.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {viewSettingsOf} from '../../../../../platform/web/view_settings.js';
import {weatherSource} from '../../../../../platform/web/scene_look_settings.js';
import {START_WIND,windOfVector,windRow,windVector} from '../../../../../platform/web/wind_setting.js';
import {LANGUAGE_EVENT,readHomeLanguage} from '../../../../../platform/web/shell/home_language.js';

const STANDARD=Object.freeze({version:1,temperature_c:15,pressure_hpa:1013.25,
  wind_east_mps:0,wind_north_mps:0,rain_mm_h:0,snow_water_mm_h:0});
const FIELDS=[
 ['temperature_c','기온','°C',-45,50],
 ['pressure_hpa','현지 기압','hPa',650,1080],
 ['rain_mm_h','강수량 (비)','mm/h',0,100],
 ['snow_water_mm_h','강수량 (눈)','mm/h',0,15],
];
const WIND_MAX_MPS=12;
const fmt=x=>String(+x.toFixed(2));
const windIn=(s,bearing=START_WIND.from)=>windOfVector({east:s.wind_east_mps,north:s.wind_north_mps},bearing);
function presetName(sample,otherwise){
 if(sample.snow_water_mm_h>0&&sample.snow_water_mm_h*6>=sample.rain_mm_h)return 'snow';
 if(sample.rain_mm_h>0)return 'rain';
 return otherwise==='rain'||otherwise==='snow'?'cloudy':otherwise;
}

export function flightWeatherSetting({document,view=viewSettingsOf(document),presets,validate,conditions,onChange=()=>{},onMotion=()=>{}}){
 const el=(tag,attrs,...kids)=>buildElement(document,tag,attrs,...kids);
 const inputs={};
 let redraw=()=>{},preferences=null;
 let draft={...STANDARD},bearing=START_WIND.from,optIn=false,explicit=null,edited=false;
 let confirmed=null,watching=false,single=null,profile=null,flying=false,playing=true;
 let lastSignature='',followFlight=true,preview=null;
 const current=()=>confirmed??single;
 const canPreview=()=>flying||!!confirmed;
 // The wind the flight on the map flies in: that of its own weather, else the calm air the dynamics have without one.
 // Nothing while no flight stands there. The card over the picture says it, and the wind socks, the rain and the clouds
 // move in the same (scene_look.js observedWind).
 const air=()=>{
   const s=current()??(watching||flying?STANDARD:null);
   if(!s)return null;
   const {speed,from}=windIn(s);
   return {speed_mps:speed,from_deg:from,vector:[s.wind_east_mps,s.wind_north_mps],
     ...(profile?{profile,baseWind:true}:{})};
 };
 // The air a weather is drawn with, with the amount chosen for it.
 const sampleFor=(key,amount)=>{
   const falls=presets[key]?.falls;
   return {...presets[key]?.station??STANDARD,...(falls&&amount!==undefined?{[falls.field]:amount}:{})};
 };
 const armed=()=>optIn&&preferences?.style==='realistic';
 const departure=()=>armed()&&!watching?{flight_weather:{...draft}}:{};
 // A flight that was prepared is prepared again only if what it leaves with has changed.
 let told=JSON.stringify({});
 function tell(){
   const now=JSON.stringify(departure());
   if(now!==told){told=now;onChange();}
 }
 function preset(key,amount){
   draft=sampleFor(key,amount);edited=false;
   blow();
 }
 // The wind somebody chose, on whichever page, is the wind of the departures too; until then it is the weather's own.
 function blow(){
   const {speed,from}=view.value.wind,own=windIn(draft,bearing);
   bearing=from??own.from;
   if(speed===null&&from===null)return;
   const {east,north}=windVector({speed:Math.min(WIND_MAX_MPS,speed??own.speed),from:bearing});
   draft={...draft,wind_east_mps:east,wind_north_mps:north};
 }
 function changed(){
   redraw();
   tell();
 }
 function change(key,low,high){
   const input=inputs[key],value=Number(input.value);
   if(current()||String(input.value).trim()===''||!Number.isFinite(value)||value<low||value>high){
     render();
     if(!current())error.textContent=inputs[key].getAttribute('aria-label')+' 범위는 '+low+'~'+high+'입니다.';
     return;
   }
   const valid=validate({...draft,[key]:value});
   if(!valid){render();return;}
   edited=true;draft=valid;
   optIn=explicit??true;
   changed();
 }
 const controls=FIELDS.map(([key,label,unit,low,high])=>{
   const input=inputs[key]=el('input',{type:'number',min:low,max:high,step:'any',inputmode:'decimal',
     'aria-label':label,'data-meteo':key,onchange:()=>change(key,low,high)});
   return el('label',{},el('span',{text:label}),el('span',{class:'wx-number'},input,el('span',{text:unit})));
 });
 let here=false;
 function choose(next){here=true;try{view.set({wind:next});}finally{here=false;}}
 const wind=windRow({document,language:readHomeLanguage(),id:name=>'departure-wind-'+name,max:WIND_MAX_MPS,change(next){
   if(current())return;
   choose(next);blow();
   // As with the numbers under it: setting one is asking for it.
   edited=true;optIn=explicit??true;
   changed();
 }});
 document.addEventListener?.(LANGUAGE_EVENT,()=>wind.setLanguage(readHomeLanguage()));
 view.watch((_value,groups)=>{
   if(here||!preferences||!groups.includes('wind'))return;
   blow();
   if(edited||armed())changed();else render();
 });
 const error=el('span',{class:'wx-error',role:'alert'});
 const reason=el('span',{class:'wx-reason'});
 const summary=el('span',{class:'wx-summary'});
 const label=el('span');
 const toggle=el('button',{type:'button',role:'switch',class:'adt-switch wx-apply',onclick:()=>{
   if(watching||flying)return;
   explicit=optIn=!optIn;
   if(optIn&&!edited)preset(preferences.weather,preferences.amount);
   changed();
 }},label,el('i'));
 const reset=el('button',{type:'button',text:'기본값',class:'wx-reset',onclick:()=>{
   if(!current()){choose({speed:null,from:null,kind:null});preset(preferences.weather);optIn=explicit===true;changed();}
 }});
 const source=weatherSource({document,source:'flight',name:'출발 기상',live:()=>followFlight,
   follow:useFlight=>{followFlight=useFlight;redraw();}});
 const caption=el('span');
 const details=el('details',{},el('summary',{},caption,summary),
   wind.row,el('div',{class:'wx-grid'},...controls),error,
   el('div',{class:'wx-foot'},reason,reset));
 const row=el('div',{class:'flight-weather'},toggle,source.row,details);
 function render(){
   const held=current(),s=held??draft;
   const active=!!held||(!watching&&armed());
   row.hidden=preferences.style!=='realistic';
   // A flight in still air also has a sky to return to, but no stored input to inspect.
   details.hidden=flying&&!held;
   caption.textContent=held?'비행 조건':'출발 기상';
   toggle.hidden=canPreview();
   source.row.hidden=!canPreview();
   source.paint();
   toggle.disabled=flying||watching;
   toggle.setAttribute('aria-checked',String(active));
   label.textContent=watching?'현재 운항은 기본 조건':'다음 비행에 반영';
   reset.disabled=!!held;reset.hidden=!!held;error.textContent='';
   reason.textContent=held?'비행 경로와 바람은 출발 설정을 유지합니다.':
     watching?'운항 초기화 전까지 화면에만 반영':'';
   const lines=[fmt(s.temperature_c)+' °C',fmt(windIn(s).speed)+' m/s'];
   if(s.rain_mm_h>0)lines.push('비 '+fmt(s.rain_mm_h));
   if(s.snow_water_mm_h>0)lines.push('눈 '+fmt(s.snow_water_mm_h));
   summary.textContent=lines.join(', ')+(lines.length>2?' mm/h':'');
   for(const [name,input] of Object.entries(inputs)){input.disabled=!!held;input.value=fmt(s[name]);}
   wind.paint(windIn(s,held?undefined:bearing),{held:!!held});
 }
 function visual(look){
   const held=current(),wind=air();
   if(canPreview()&&!followFlight&&preview){
     // A local scene choice, not a new flight sample. Keep airspeed cues,
     // the windsocks and precipitation drift in the flight's own wind.
     const {time,season,style,quality,softEdges}=look;
     return {...preview,time,season,style,quality,softEdges,observedWind:wind.vector};
   }
   // Mission setup sends only the wind in standard air. Keep the display
   // weather just as in calm air. A measured or wet sample still owns its sky.
   const windOnly=single&&single.temperature_c===STANDARD.temperature_c&&single.pressure_hpa===STANDARD.pressure_hpa&&
     !single.rain_mm_h&&!single.snow_water_mm_h&&Math.hypot(single.wind_north_mps,single.wind_east_mps)>0;
   if(flying&&!watching&&(!held||windOnly))return {...look,observedWind:wind.vector};
   const drawn=held?{...look,weather:presetName(held,look.weather),station:{...held}}:
     edited||armed()?{...look,weather:presetName(draft,look.weather),station:{...draft}}:look;
   return wind?{...drawn,observedWind:wind.vector}:drawn;
 }
 function update(id){
   const next=JSON.stringify([watching,current(),flying,profile,id]);
   if(next===lastSignature)return;
   lastSignature=next;
   followFlight=true;preview=null;
   redraw();
 }
 return {row,inputs:{...inputs,speed:wind.speed,from:wind.bearing},wind,toggle,departure,air,visual,conditions,onChange:tell,
   // Another weather brings its own numbers; another amount of the same one is only that.
   select(key,look){
     const shown=edited||armed()?presetName(draft,preferences.weather):preferences.weather,falls=presets[key]?.falls;
     if(key===shown&&falls&&look?.amount!==undefined){draft={...draft,[falls.field]:look.amount};return;}
     preset(key,look?.amount);
     optIn=explicit===true;
   },
   get canPreview(){return canPreview();},
   get previewing(){return canPreview()&&!followFlight;},
   preview(look){preview=look;followFlight=false;},
   get note(){return this.previewing?'화면과 소리에만 반영':flying?'출발 설정':confirmed?'비행에 반영됨':!watching&&armed()?'출발 시 적용':'표시만 변경';},
   attach(look,refresh){preferences=look;redraw=refresh;preset(look.weather,look.amount);lastSignature=JSON.stringify([false,null,false,null,null]);},
   paint(look){
     preferences=look;render();
   },
   setScenario(status){
     watching=!!status&&['playing','paused','finished'].includes(status.state);
     confirmed=watching?validate(status.flight_weather):null;
     if(status){single=null;profile=null;flying=false;}
     const advance=status?.state!=='paused'&&status?.state!=='finished';
     if(advance!==playing){playing=advance;onMotion(advance);}
     update(watching?status.run_id:null);
   },
   setSingle(plan){
     if(watching)return;
     single=validate(plan?.request?.flight_weather??plan?.flight_weather);flying=Boolean(plan);
     const variation=plan?.request?.wind_profile??plan?.wind_profile;
     profile=single&&['gust','veer'].includes(variation)?variation:null;
     update(plan?.plan_id??plan?.run_id);
   },
 };
}
