import {btn,field,num,smart,stats,stages} from './instruments.js';
import {windControls} from './wind_controls.js';
import {flightForces} from './flight_flow.js';

export function weatherInputs(v){
  const {t,weather}=v;
  return field({...v,options:{wind_speed_mps:weather.speed}},'wind_speed_mps')+windControls({t,inlet:weather},true);
}

export function flightReadings({t}){
  const readings=[
    [t('최대 모터 부하','Motor load'),'maxLoad','%'],[t('상승률','Climb'),'climb','m/s'],[t('틸트 각도','Tilt'),'tilt','°'],
    [t('수직 추력','Up thrust'),'up','N'],[t('전방 추력','Fwd thrust'),'forward','N'],[t('외부 풍속','Wind'),'wind','m/s']
  ];
  return '<div class="fl-air-readout">'+stats(readings.map(([label,key,unit])=>[label,'<output data-flight="'+key+'">–</output>',unit]))+'</div>';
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
    up,forward,wind:Math.hypot(...(f.wind_ned_mps??[0,0,0]))};
  for(const node of v.root.querySelectorAll('[data-flight]')){
    const value=num(values[node.dataset.flight],1);
    if(node.textContent!==value)node.textContent=value;
  }
  for(const node of v.root.querySelectorAll('[data-load]')){
    const value=smart(f.rotor_thrust_n[+node.dataset.load])+' N';
    if(node.textContent!==value)node.textContent=value;
  }
}

