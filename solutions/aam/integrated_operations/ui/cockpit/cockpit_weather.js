// The bottom glass displays the field sample saved with this flight. A
// changed appearance can supply a preview, never a measured in-flight wind.
import {buildElement} from '../../../../../platform/web/dom_builder.js';

const finite=Number.isFinite;
// The language layer can translate a label between samples. Compare with
// the last input so a translated label isn't reinserted each frame.
const inputs=new WeakMap();
const value=(node,text)=>{
  if(inputs.get(node)===text)return;
  inputs.set(node,text);
  if(node.textContent!==text)node.textContent=text;
};
function precipitation(sample,condition){
  if(!sample)return condition??'';
  const rain=sample.rain_mm_h>0,snow=sample.snow_water_mm_h>0;
  return rain?(snow?'비와 눈':'비'):snow?'눈':'강수 없음';
}
const decimal=n=>finite(n)?n.toFixed(1):'—';
const distance=m=>finite(m)&&m>0?m:null;

export function cockpitWeather(format,{atmosphere,plan,clock,heading,wind}){
  if(!format)return null;
  const {presets,validate,station}=format;
  const running=['playing','paused','finished'].includes(clock?.state);
  const saved=validate(plan?plan.request?.flight_weather??plan.flight_weather:running?clock.flight_weather:null);
  const light=atmosphere?.active?atmosphere.parameters:null;
  const scene=presets[light?.look?.weather];
  const actual=Array.isArray(wind)&&wind.length===3&&wind.every(finite)?
    {...saved,wind_north_mps:wind[0],wind_east_mps:wind[1]}:null;
  return {
    // Without a sample the air the sky is drawn with: the weather's own, at the amount chosen for it.
    station:actual??saved??validate(station?.(light?.look)??light?.look?.station)??validate(scene?.station),
    ...(actual?{source:'비행 중 바람'}:{}),
    applied:!!(actual||saved),heading:finite(heading)?heading:null,condition:scene?.label,
    visibility:distance(light?.haze?.visibility),base:distance(light?.cloud?.base),
  };
}

// The saved vector is the direction of motion. The dial reports the direction
// of origin clockwise from north. Positive components mean from ahead/right.
export function windAtHeading(station,heading){
  if(!station)return null;
  const n=-station.wind_north_mps,e=-station.wind_east_mps,speed=Math.hypot(n,e);
  if(!finite(speed))return null;
  const known=finite(heading),a=known?heading*Math.PI/180:0;
  return {
    speed,from:speed<.05?null:(360+Math.round(Math.atan2(e,n)*180/Math.PI))%360,
    head:known?n*Math.cos(a)+e*Math.sin(a):null,
    right:known?e*Math.cos(a)-n*Math.sin(a):null,
  };
}

export class CockpitWeather {
  constructor(document,title){
    const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
    const label=text=>el('span',{text});
    const cell=(name,unit,key)=>{
      const caption=this[key+'Label']=label(name);
      const number=this[key]=el('b',{text:'—'});
      return el('div',{class:'wx-value'},caption,number,el('small',{text:unit}));
    };
    this.arrow=el('i',{class:'wx-arrow',hidden:''});
    this.rose=el('div',{class:'wx-rose','aria-hidden':'true'},
      ...['N','E','S','W'].map(t=>el('em',{text:t})),this.arrow);
    this.from=el('b',{text:'—'});
    this.speed=el('b',{text:'—'});
    this.source=el('strong');
    this.condition=el('span');
    const wind=el('div',{class:'wx-wind'},this.rose,
      el('div',{class:'wx-wind-digits'},label('FROM'),this.from,
        el('div',{},this.speed,el('small',{text:'m/s'}))));
    const station=el('div',{class:'wx-station'},
      cell('기온','°C','temperature'),cell('기압','hPa','pressure'),
      cell('비','mm/h','rain'),cell('눈 물환산','mm/h','snow'));
    this.details=el('div',{class:'wx-input'},wind,station);
    this.components=el('div',{class:'wx-components'},cell('종풍','m/s','head'),cell('측풍','m/s','cross'));
    this.scene=el('div',{class:'wx-scene'},cell('모사 시정','km','visibility'),cell('구름 하단','m','base'));
    this.root=el('section',{class:'cockpit-screen cockpit-ground-mfd cockpit-wx-mfd',
      'aria-label':'기상 조건',hidden:''},title,
      el('div',{class:'wx-source'},this.source,this.condition),this.details,this.scene,this.components);
  }
  paint(report,stale){
    const {station:s,applied,condition,visibility,base}=report;
    const wind=windAtHeading(s,!stale&&applied?report.heading:null);
    value(this.source,report.source??(applied?'출발 조건':s?'화면 효과':'비행 기상 미입력'));
    value(this.condition,report.sky??precipitation(s,condition));
    const mode=applied?'departure':s?'preview':'sky';
    if(this.root.getAttribute('data-sample')!==mode)this.root.setAttribute('data-sample',mode);
    value(this.from,wind?.from!=null?String(wind.from).padStart(3,'0')+'°':wind?'CALM':'—');
    value(this.speed,decimal(wind?.speed));
    if(this.arrow.hidden!==(wind?.from==null))this.arrow.hidden=wind?.from==null;
    if(wind?.from!=null){
      const rotation='rotate('+wind.from+'deg)';
      if(this.arrow.style.transform!==rotation)this.arrow.style.transform=rotation;
    }
    value(this.temperature,decimal(s?.temperature_c));
    value(this.pressure,decimal(s?.pressure_hpa));
    value(this.rain,decimal(s?.rain_mm_h));
    value(this.snow,decimal(s?.snow_water_mm_h));
    value(this.visibility,visibility==null?'—':decimal(visibility/1000));
    value(this.base,base==null?'—':String(Math.round(base)));
    const {head,right}=wind??{};
    value(this.headLabel,!finite(head)||Math.abs(head)<.05?'종풍':head<0?'뒷바람':'맞바람');
    value(this.crossLabel,!finite(right)||Math.abs(right)<.05?'측풍':right<0?'왼쪽 바람':'오른쪽 바람');
    value(this.head,decimal(Math.abs(head??NaN)));
    value(this.cross,decimal(Math.abs(right??NaN)));
  }
}
