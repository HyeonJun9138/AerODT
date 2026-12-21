// The weather editor owns a launch request, never the in-flight sample.
// A preset selected in this tab can arm the next operation. A remembered
// sky or a closed recording by itself never changes the next mission.
import {buildElement} from '../../../../../platform/web/dom_builder.js';

const STANDARD=Object.freeze({version:1,temperature_c:15,pressure_hpa:1013.25,
  wind_east_mps:0,wind_north_mps:0,rain_mm_h:0,snow_water_mm_h:0});
const FIELDS=[
 ['temperature_c','기온','°C',-45,50],
 ['pressure_hpa','현지 기압','hPa',650,1080],
 ['speed','풍속','m/s',0,12],
 ['from','불어오는 방향','°',0,360],
 ['rain_mm_h','강우량','mm/h',0,100],
 ['snow_water_mm_h','강설량 ‧ 물 환산','mm/h',0,15],
];
const fmt=x=>String(+x.toFixed(2));
const speed=s=>Math.hypot(s.wind_east_mps,s.wind_north_mps);
const from=s=>speed(s)<1e-7?0:(Math.atan2(-s.wind_east_mps,-s.wind_north_mps)*180/Math.PI+360)%360;
function presetName(sample,otherwise){
 if(sample.snow_water_mm_h>0&&sample.snow_water_mm_h*6>=sample.rain_mm_h)return 'snow';
 if(sample.rain_mm_h>0)return 'rain';
 return otherwise==='rain'||otherwise==='snow'?'cloudy':otherwise;
}

export function flightWeatherSetting({document,presets,validate,conditions,onChange=()=>{},onMotion=()=>{}}){
 const el=(tag,attrs,...kids)=>buildElement(document,tag,attrs,...kids);
 const inputs={};
 let redraw=()=>{},preferences=null;
 let draft={...STANDARD},bearing=0,optIn=false,explicit=null,edited=false;
 let confirmed=null,watching=false,single=null,playing=true;
 let lastSignature='';
 const current=()=>confirmed??single;
 const sampleFor=key=>({...presets[key]?.station??STANDARD});
 const armed=()=>optIn&&preferences?.style==='realistic';
 const departure=()=>armed()&&!watching?{flight_weather:{...draft}}:{};
 function preset(key,chosen){
   draft=sampleFor(key);bearing=from(draft);edited=false;
   optIn=chosen?(explicit??!!presets[key]?.station):false;
 }
 function changed(){
   redraw();
   onChange();
 }
 function change(key,low,high){
   const input=inputs[key],value=Number(input.value);
   if(current()||String(input.value).trim()===''||!Number.isFinite(value)||value<low||value>high){
     render();
     if(!current())error.textContent=inputs[key].getAttribute('aria-label')+' 범위는 '+low+'~'+high+'입니다.';
     return;
   }
   const next={...draft};
   if(key==='speed'||key==='from'){
     const rate=key==='speed'?value:Math.min(12,speed(next));
     if(key==='from')bearing=value%360;
     const radians=bearing*Math.PI/180;
     next.wind_east_mps=-Math.sin(radians)*rate;
     next.wind_north_mps=-Math.cos(radians)*rate;
   }else next[key]=value;
   const valid=validate(next);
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
 const error=el('span',{class:'wx-error',role:'alert'});
 const reason=el('span',{class:'wx-reason'});
 const summary=el('span',{class:'wx-summary'});
 const label=el('span');
 const toggle=el('button',{type:'button',role:'switch',class:'adt-switch wx-apply',onclick:()=>{
   if(watching||current())return;
   explicit=optIn=!optIn;
   changed();
 }},label,el('i'));
 const reset=el('button',{type:'button',text:'기본값',class:'wx-reset',onclick:()=>{
   if(!current()){preset(preferences.weather,true);changed();}
 }});
 const row=el('div',{class:'flight-weather'},toggle,
   el('details',{},el('summary',{},el('span',{text:'출발 기상'}),summary),
   el('div',{class:'wx-grid'},...controls),error,
   el('div',{class:'wx-foot'},reason,reset)));
 function render(){
   const held=current(),s=held??draft;
   const active=!!held||(!watching&&armed());
   row.hidden=preferences.style!=='realistic';
   toggle.disabled=!!held||watching;
   toggle.setAttribute('aria-checked',String(active));
   label.textContent=held?(single&&!confirmed?'저장된 비행 기상':'운항에 적용 중'):watching?'현재 운항은 기본 조건':'다음 비행에 반영';
   reset.disabled=!!held;reset.hidden=!!held;error.textContent='';
   reason.textContent=held?(watching?'운항 초기화 후 변경할 수 있습니다.':'비행 기록을 닫으면 이전 설정으로 돌아갑니다.'):
     watching?'운항을 초기화하기 전까지 화면에만 반영됩니다.':'풍향은 북쪽 0°, 동쪽 90° 기준입니다.';
   const lines=[fmt(s.temperature_c)+' °C',fmt(speed(s))+' m/s'];
   if(s.rain_mm_h>0)lines.push('비 '+fmt(s.rain_mm_h));
   if(s.snow_water_mm_h>0)lines.push('눈 '+fmt(s.snow_water_mm_h));
   summary.textContent=lines.join(', ')+(lines.length>2?' mm/h':'');
   const values={...s,speed:speed(s),from:held?from(s):bearing};
   for(const [name,input] of Object.entries(inputs)){input.disabled=!!held;input.value=fmt(values[name]);}
 }
 function visual(look){
   const held=current();
   if(held)return {...look,weather:presetName(held,look.weather),station:{...held}};
   return edited||armed()?{...look,weather:presetName(draft,look.weather),station:{...draft}}:look;
 }
 function update(){
   const next=JSON.stringify([watching,current()]);
   if(next===lastSignature)return;
   lastSignature=next;
   redraw();
 }
 return {row,inputs,toggle,departure,visual,conditions,onChange,
   select(key){preset(key,true);},
   get locked(){return !!current();},
   get note(){return current()?'비행에 반영됨':!watching&&armed()?'출발 시 적용':'표시만 변경';},
   attach(look,refresh){preferences=look;redraw=refresh;preset(look.weather,false);lastSignature=JSON.stringify([false,null]);},
   paint(look){
     preferences=look;render();
   },
   setScenario(status){
     watching=!!status&&['playing','paused','finished'].includes(status.state);
     confirmed=watching?validate(status.flight_weather):null;
     if(status)single=null;
     const advance=status?.state!=='paused'&&status?.state!=='finished';
     if(advance!==playing){playing=advance;onMotion(advance);}
     update();
   },
   setSingle(plan){
     if(watching)return;
     single=validate(plan?.request?.flight_weather??plan?.flight_weather);
     update();
   },
 };
}
