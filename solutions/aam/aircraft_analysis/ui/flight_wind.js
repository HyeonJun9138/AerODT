import {btn,fold,check,choices,field,line,num,smart,stats,stages} from './instruments.js';
import {windControls,inletLabel} from './wind_controls.js';
import {flightForces} from './flight_flow.js';

export function weatherInputs(v){
  const {t,book,weather,options}=v;
  const summary=weather.speed?inletLabel(t,weather)+', '+num(weather.speed)+' m/s':t('무풍','Calm');
  const controls=field({...v,options:{wind_speed_mps:weather.speed}},'wind_speed_mps')+
    windControls({t,inlet:weather},true)+field(v,'height');
  if(!book.directional_wind)return '';
  return (v.trial?line(t('바람','Wind'),summary):'')+controls;
}

export function flightReadings(v){
  const {t}=v;
  const readings=[
    [t('최대 모터 부하','Motor load'),'maxLoad','%'],[t('상승률','Climb'),'climb','m/s'],[t('틸트 각도','Tilt'),'tilt','°'],
    [t('수직 추력','Up thrust'),'up','N'],[t('전방 추력','Fwd thrust'),'forward','N'],[t('출력','Power'),'power','kW']
  ];
  return fold('air',t('실시간 추력과 흐름 표시','Live thrust and flow display'),'<div class="fl-air-readout">'+
    stats(readings.map(([label,key,unit])=>[label,'<output data-flight="'+key+'">–</output>',unit]))+
    (v.stage?'<div class="fl-display-options">'+check(t('추력 벡터','Thrust vectors'),v.flightArrows,'flight:arrows')+
      check(t('표면 압력','Pressure'),v.flightPressure,'flight:pressure')+'</div>'+
      choices('tracer',[['smoke',t('연무','Smoke')],['line',t('유선','Traces')],['off',t('흐름 끄기','Hide flow')]],
        v.flow?v.flowStyle:'off'):'')+'</div>');
}

// Score the held-altitude portions only. A departure starts at ground
// level and the landing target is zero while the aircraft is descending.
export function flightMoment(v){
  const {trial,t}=v,frames=trial.frames;
  let index=-1,offset=0;
  for(const [i,f] of frames.entries()){
    if(f.stage==='takeoff'||f.stage==='landing')continue;
    const e=f.altitude_m-f.target_m;
    if(Math.abs(e)>Math.abs(offset)){offset=e;index=i;}
  }
  if(index<0||Math.abs(offset)<.05)return '';
  const f=frames[index];
  const label=t('최대 고도 편차','Peak height error')+' '+(offset>0?'+':'')+num(offset,1)+' m';
  const moment=stages(t)[f.stage]+', '+num(f.time_s)+' s';
  return btn('inspect:'+index,'<span>'+label+'</span><small>'+moment+'</small>','chart','fl-wide fl-moment',
    'title="'+t('이 시점에서 일시정지','Pause at this sample')+'"');
}

export function showFlightReadings(v,f){
  const {up,forward}=flightForces(v.stats.geometry,f);
  const values={maxLoad:100*f.saturation,climb:f.climb_mps,tilt:f.tilt_deg,
    up,forward,power:f.power_kw};
  for(const node of v.root.querySelectorAll('[data-flight]')){
    const value=num(values[node.dataset.flight],1);
    if(node.textContent!==value)node.textContent=value;
  }
  for(const node of v.root.querySelectorAll('[data-load]')){
    const value=smart(f.rotor_thrust_n[+node.dataset.load])+' N';
    if(node.textContent!==value)node.textContent=value;
  }
}

