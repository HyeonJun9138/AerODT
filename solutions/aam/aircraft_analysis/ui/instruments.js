import {iconSvg} from '../../../../platform/web/shell/icons.js';

export const endpoint='/api/v1/flight-lab/';
export const escapeText=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const formats=new Map();
export function num(x,n=1){
  if(x==null||!Number.isFinite(+x))return '–';
  if(!formats.has(n))formats.set(n,new Intl.NumberFormat('en-US',{maximumFractionDigits:n,minimumFractionDigits:n}));
  return formats.get(n).format(Math.abs(x)<.5*10**(-n)?0:Number(x));
}
export const smart=(x,n=1)=>num(x,Math.abs(x)<.1&&x?3:Math.abs(x)<2&&x?2:n);
export const icon=(id,n=16)=>iconSvg(id,{size:n});
export const btn=(a,t,i='',cl='',attrs='')=>`<button type="button" data-do="${a}" class="fl-button ${cl}" ${attrs}>${i?icon(i):''}${t}</button>`;
export const ico=(a,t,i,on=false)=>btn(a,'',i,'fl-icon',`title="${t}" aria-label="${t}" ${on?'aria-pressed="true"':''}`);
export function choices(action,list,selected,extra=''){
  return `<div class="fl-switch ${extra}">${list.map(([value,label])=>btn(action+':'+value,label,'','',`aria-pressed="${value===selected}"`)).join('')}</div>`;
}
export const fold=(key,title,content)=>`<details class="fl-fold" data-fold="${key}"><summary>${title}</summary>${content}</details>`;
export const stats=rows=>`<dl class="fl-stats">${rows.map(([key,value,unit=''])=>
  `<div><dt>${key}</dt><dd>${value}<small>${unit}</small></dd></div>`).join('')}</dl>`;
export const fact=(key,value,unit='')=>`<div class="fl-fact"><span>${key}</span><b>${value}</b><small>${unit}</small></div>`;
export const line=(label,value)=>`<div class="fl-line"><span>${label}</span><b>${value}</b></div>`;
export const hint=t=>`<p class="fl-hint">${t}</p>`;
export const check=(t,on,action)=>`<button type="button" class="fl-check" role="switch" aria-checked="${on}" data-do="${action}"><span>${t}</span><i></i></button>`;
export const layoutNames=t=>({
  'quadrotor-x':t('쿼드로터','Quadrotor'),'hexarotor-x':t('헥사로터','Hexarotor'),
  'vtol-front-tiltrotor':t('전방 틸트, 4축','Front tilt, 4 rotors'),
  'vtol-quad-tiltrotor':t('전체 틸트, 4축','All tilt, 4 rotors'),
  'vtol-joby-tiltrotor':t('전체 틸트, 6축','All tilt, 6 rotors'),
  'vtol-octo-tiltrotor':t('전체 틸트, 8축','All tilt, 8 rotors'),
  'vtol-quad-pusher':t('리프트 + 푸셔','Lift + pusher')
});
export const stages=t=>({mission:t('전체 임무','Full mission'),takeoff:t('수직 이륙','Vertical takeoff'),
  transition:t('순항 전환','To cruise'),cruise:t('순항','Cruise'),reverse:t('착륙 전환','To landing'),
  landing:t('수직 착륙','Vertical landing'),oei:t('모터 고장 (OEI)','One motor out'),gust:t('돌풍','Gust'),
  step:t('횡이동','Side step'),accelerate:t('가속','Accelerate'),decelerate:t('감속','Decelerate')});

export function inputs(t){
  return {
    seats:[t('좌석 수','Seats'),'',1],mtow_kg:[t('최대 이륙 중량','MTOW'),'kg',.01],length_m:[t('동체 길이','Body length'),'m',.01],
    width_m:[t('동체 폭','Body width'),'m',.005],span_m:[t('날개 폭','Wingspan'),'m',.01],
    area_m2:[t('주익 면적','Wing area'),'m²',.005],wing_pct:[t('주익 위치','Wing station'),'%',.1],
    wing_height:[t('주익 설치 높이','Mount height'),'%',.01],sweep_deg:[t('후퇴각','Sweep'),'°',.1],
    incidence_deg:[t('붙임각','Incidence'),'°',.1],dihedral_deg:[t('상반각','Dihedral'),'°',.1],
    tail_ratio:[t('수평미익 면적비','Horizontal tail'),'%',.005],fin_ratio:[t('수직미익 면적비','Vertical tail'),'%',.005],
    cg_pct:[t('무게중심 위치','CG station'),'%',.1],diameter_m:[t('프로펠러 직경','Prop diameter'),'m',.005],
    motor_kw:[t('모터당 최대 출력','Peak per motor'),'kW',.002],battery_kwh:[t('배터리 용량','Battery'),'kWh',.001],
    cruise_mps:[t('설계 순항 속도','Design cruise'),'m/s',.1],tilt_rate:[t('틸트 속도','Tilt rate'),'°/s',1],
    damping:[t('감쇠비','Damping ratio'),'',.01],response:[t('자세 응답 배율','Attitude response'),'×',.01],
    velocity_gain:[t('속도 이득','Velocity gain'),'1/s',.01],
    temp:[t('대기 온도','Air temperature'),'°C',1,-30,50],elevation:[t('기준 고도','Elevation'),'m',10,0,4500],
    speed:[t('풍속','Wind speed'),'m/s',.1,0,125],alpha:[t('기체 피치','Rig pitch'),'°',.5,-12,22],
    wind_speed_mps:[t('외부 풍속','Wind speed'),'m/s',.1,0,14],
    wind:[t('측풍','Crosswind'),'m/s',.5,-14,14],height:[t('목표 높이','Target height'),'m',1,5,90],
    tilt:[t('틸트 각도','Tilt angle'),'°',.1,0,90],
  };
}

const ratios=['wing_height','tail_ratio','fin_ratio'];
export function designValue(labels,k,value){
  const unit=labels[k]?.[1]??'';
  const scaled=ratios.includes(k)?value*100:value;
  return num(scaled,3)+(unit&&unit!=='%'&&unit!=='°'?' ':'')+unit;
}
export function field(lab,k){
  const {t,d,book,options}=lab;
  const [label,unit,step,min,max]=inputs(t)[k];
  const value=d[k]??options[k],factor=ratios.includes(k)?100:1;
  const [bound,hi]=book.limits[k]??[min,max];
  const lo=k==='area_m2'&&d.airframe.startsWith('vtol-') ? .025 : bound;
  const title=k==='span_m'&&!d.area_m2?t('모터 대각 거리','Motor diagonal'):label;
  const accuracy=x=>Number((x*factor).toFixed(5));
  // An area has two decimals, as in the tables. The design keeps its own number until another one is typed.
  const shown=k==='area_m2'&&value>=1?Number(value.toFixed(2)):accuracy(value);
  // A useful drag scale around the aircraft size. Numeric input retains the full SI envelope.
  const ranged=hi/Math.max(lo,.01)>100&&min===undefined&&k!=='seats';
  const interval=ranged?(value>=100?1:value>=15?.1:value>=2?.01:.001):step;
  // The slider counts from its low end: on the grid of its steps a dragged value is a round number.
  const low=ranged?Math.max(lo,Math.round(value*.54/interval)*interval):lo;
  const high=ranged?Math.min(hi,value*1.62):hi;
  return `<div class="fl-field"><label for="fl-${k}">${title}</label><input type="range" data-key="${k}" aria-label="${title}"
    min="${accuracy(low)}" max="${accuracy(high)}" step="${accuracy(interval)}" value="${accuracy(value)}" data-factor="${factor}">
    <div><input id="fl-${k}" type="number" inputmode="decimal" min="${accuracy(lo)}" max="${accuracy(hi)}" value="${shown}"
      data-factor="${factor}" step="any" data-key="${k}"><span>${unit}</span></div></div>`;
}

export function graph(title,series,{unit='',labels=[],focus=-1,x='',ends=null,playback=false,cursor=false,sampleCount=series[0].length}={}){
  const data=series.flat().filter(Number.isFinite);
  if(!data.length)return '';
  const lo=Math.min(0,...data),hi=Math.max(0,...data),range=hi-lo||1;
  const X=i=>2+291*i/Math.max(1,sampleCount-1);
  const Y=y=>4+82*(hi-y)/range;
  const paths=series.map((values,i)=>`<polyline class="fl-trace-${i}" fill="none" stroke-width="${i?1.15:1.45}" vector-effect="non-scaling-stroke"
    points="${values.map((v,j)=>X(j).toFixed(1)+','+Y(v).toFixed(1)).join(' ')}"/>`).join('');
  return `<figure class="fl-plot"><figcaption>${title} <span>${unit}</span></figcaption>
    <div><aside><span>${smart(hi)}</span><span>${smart(lo)}</span></aside>
    <svg ${playback?'data-flight-plot':''} viewBox="0 0 295 90" preserveAspectRatio="none" role="img" aria-label="${title}">
      <path d="M1 4H294 M1 45H294 M1 86H294" fill="none" stroke="currentColor" opacity=".14"/>
      <path d="M1 ${Y(0)}H294" stroke="currentColor" opacity=".34"/>
      ${paths}${focus>=0?`<path d="M${X(focus)} 2V89" stroke="currentColor" opacity=".65"/>`:''}
      ${playback||cursor?'<path class="fl-cursor" d="M0 1V89" stroke="currentColor" stroke-width="1" vector-effect="non-scaling-stroke"/>':''}
    </svg></div>
    ${ends?`<div class="fl-ends"><span>${ends[0]}</span>${x}<span>${ends[1]}</span></div>`:''}
    <footer>${labels.map((label,i)=>`<span class="fl-trace-${i}">${label}</span>`).join('')}</footer></figure>`;
}

export function warnings(t){
  return {rotors:t('회전면 겹침, 직경 축소 또는 간격 확대 필요','Disks overlap: smaller propellers or wider spacing'),
    body:t('동체와 날개 비율 확인 필요','Body and wing proportions to check'),
    loading:t('중량 초과, 배터리 용량 또는 좌석 수 축소 필요','Overweight: smaller battery or fewer seats'),
    seats:t('좌석 수에 비해 작은 동체','Body too small for the seats'),
    hover:t('이륙 추력 여유 부족, 모터 출력 또는 직경 확대 필요','Low takeoff thrust margin: more power or disk area'),
    wing:t('날개 가로세로비 범위 밖 (3~22)','Wing aspect ratio outside 3 to 22'),
    stall:t('실속 속도 근접, 주익 면적 또는 순항 속도 확대 필요','Close to stall: more wing area or cruise speed'),
    trim:t('정적 여유 권장 범위 밖, 주익과 무게중심 조정 필요','Static margin outside the advised range: wing and CG'),
    power:t('순항 출력 부족, 속도 축소 또는 출력 확대 필요','Short of cruise power: lower speed or more power')};
}
