import {hint,num,smart} from './instruments.js';

export const sweepPeriod=1/30;

// Integrate the unrounded angle. At 8 degrees/s the displayed increments
// alternate between 0.2 and 0.3 degrees without drifting from the drive.
export function nextTilt(angle,dir,rate){
  const raw=angle+dir*rate*sweepPeriod;
  const tilt=Math.max(0,Math.min(90,Math.round(10*raw)/10));
  return {angle:tilt===90||tilt===0?tilt:raw,tilt,dir:tilt===90?-1:dir,done:tilt===0&&dir<0};
}

// Retain only the four measured scalar changes, never copies of the skin
// or the wake. An outbound and a return pass use one steady-state curve.
export function recordTilt(v,data){
  if(!data?.impact||(!v.sweep&&!v.survey))return;
  const {setup:s}=data.propulsion;
  const key=JSON.stringify([s.speed,data.alpha,data.inlet,s.target,s.level,s.rho,s.ground,s.ground?s.gap:0,s.interact]);
  if(v.survey?.key!==key||v.survey?.model!==v.stage.model.uuid)v.survey=null;
  if(!v.sweep&&!v.survey?.last)return;
  const run=v.survey??={model:v.stage.model.uuid,key,points:new Map()};
  const m=data.impact;
  const receiver=m.front&&s.interact;
  run.points.set(data.tilt,{
    angle:data.tilt,wing:m.wing?.mean,tail:m.tail?.mean,
    inlet:receiver?m.incoming:null,rear:receiver?m.thrust:null
  });
  run.low=Math.min(run.low??90,data.tilt);
  run.high=Math.max(run.high??0,data.tilt);
  run.last=false;
}

export function measuredPeaks(points){
  // Keep the sign at the maximum absolute change. Ignore missing stations
  // rather than fabricating a zero on an aircraft without that surface.
  return ['wing','tail','inlet','rear'].flatMap(k=>{
    const samples=points.filter(p=>Number.isFinite(p[k])).sort((a,b)=>a.angle-b.angle);
    if(samples.length<2)return [];
    const peak=samples.reduce((a,b)=>Math.abs(b[k])>Math.abs(a[k])?b:a);
    if(Math.abs(peak[k])<.0005)return [];
    return [{k,samples,angle:peak.angle,value:peak[k]}];
  });
}

function sparkline({samples,k},current){
  let lo=0,hi=0;
  for(const item of samples){lo=Math.min(lo,item[k]);hi=Math.max(hi,item[k]);}
  const x=t=>2+96*t/90,y=v=>21-18*(v-lo)/(hi-lo);
  const path=samples.map(p=>x(p.angle).toFixed(2)+','+y(p[k]).toFixed(2)).join(' ');
  const a=x(current);
  return `<svg viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
    <path d="M2 ${y(0)} H98 M${a} 0 V24" stroke="currentColor" opacity=".3"/>
    <polyline points="${path}" fill="none" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

export function showTiltHistory(v,data){
  const box=v.query('.fl-survey');
  if(!box)return;
  const t=v.t;
  box.hidden=!v.survey||v.survey.points.size<2;
  if(box.hidden)return;
  const head=box.querySelector('summary');
  const label=t('틸트별 영향','Tilt effects')+' · '+num(v.survey.low,1)+'° – '+num(v.survey.high,1)+'°';
  if(head.textContent!==label)head.textContent=label;
  // Wait for the stop before building the graph. This also leaves
  // keyboard focus on the chosen peak when its pressure map comes back.
  if(v.sweep){box.open=false;return;}
  const labels={wing:t('주익 |Δp|','Wing |Δp|'),tail:t('미익 |Δp|','Tail |Δp|'),
    inlet:t('뒤 유입 변화','Rear ΔV'),rear:t('뒤 추력 변화','Rear ΔT')};
  const units={wing:'Pa',tail:'Pa',inlet:'m/s',rear:'N'};
  const peaks=measuredPeaks(Array.from(v.survey.points.values()));
  const body=box.querySelector('div');
  const active=body.contains(v.document.activeElement)?v.document.activeElement.dataset.measure:null;
  body.innerHTML=peaks.map(p=>`<button type="button" data-do="tilt-at:${p.angle}" data-measure="${p.k}">
    <span>${labels[p.k]}</span>${sparkline(p,data.tilt)}
    <strong>${smart(p.value)} ${units[p.k]}</strong><b>${num(p.angle,1)}°</b></button>`).join('')+
    hint(peaks.length?t('변화가 가장 컸던 각도로 이동합니다. 각 그래프는 0–90° 구간에서 개별 눈금을 사용합니다.',
      'Select a peak to revisit its angle. Each 0–90° curve uses its own scale.'):
      t('측정 구간에서 뚜렷한 변화가 없습니다.','No significant changes in this pass.'));
  if(active)body.querySelector('[data-measure="'+active+'"]')?.focus({preventScroll:true});
}

