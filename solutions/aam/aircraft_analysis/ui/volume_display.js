import {volumeGrid} from './volume_grid.js';
import {hint,num} from './instruments.js';

function gridLabel(t,volume,n){
  if(!n)return t('끄기 · 기본 유선','Off · basic flow');
  const {grid,inputs}=volume.solver??{};
  if(!grid?.bounds||!inputs)return t('기체 기준','Airframe')+' 1/'+n;
  const g=volumeGrid(n,grid.bounds),mm=1000*inputs.span/n;
  return num(mm,mm<10?1:0)+' mm · '+num(g.width*g.height,0)+t('셀',' cells');
}

// The worker obtains the actual outer extents after the control mounts.
// Refresh labels in place so the panel keeps its focus and scroll offset.
export function labelGrid(t,volume,select){
  if(!select)return;
  for(const item of select.options)item.textContent=gridLabel(t,volume,Number(item.value));
}

export function gridOptions(t,volume){
  if(!volume)return '';
  if(!volume.supported)return hint(t('이 환경에서는 기본 유선 모형을 사용합니다.','Using the basic flow model on this device.'));
  const value=volume.enabled?volume.resolution:0;
  const options=[0,48,72,96,128].map(n=>{
    const label=gridLabel(t,volume,n);
    return `<option value="${n}" ${value===n?'selected':''}>${label}</option>`;
  });
  return `<label class="fl-text fl-drive fl-subject">${t('GPU 3D 격자','GPU 3D grid')}
    <select data-choice="volume">${options.join('')}</select></label>`;
}

export function volumeLegend(t,volume){
  if(!volume?.active)return '';
  const {readings:r,seconds}=volume;
  const items=[];
  if(r?.wing!=null)items.push([t('주익','Wing'),num(r.wing,0),'Pa']);
  if(r?.tail!=null)items.push([t('미익','Tail'),num(r.tail,0),'Pa']);
  if(r?.through!=null)items.push([t('뒤 로터 통과','Rear flow'),num(r.through,1),'m/s']);
  if(r?.thrust!=null)items.push([t('뒤 추력','Rear thrust'),num(r.thrust/1000,2),'kN']);
  const rate=volume.solver?.rate;
  const scale=rate?` · <strong>${num(rate,2)}×</strong>`:'';
  return `<b>GPU 3D</b><span>${t('유동 시간','Flow time')} ${num(seconds,2)} s${scale}</span>`+
    items.map(([k,v,u])=>`<span>${k} <strong>${v}</strong> ${u}</span>`).join('');
}

export function volumeNote(t,rake){
  return hint(t('날개는 아래·위 면의 평균 압력차, 뒤 로터는 회전면을 통과하는 축 방향 평균 속도와 합산 추력입니다.',
    'Wing and tail show mean lower minus upper pressure. Rear values show average axial speed through the disks and total thrust.'))+
    (rake==='overview'||rake==='all'?hint(t('청록·주황 구름은 회전이 변형보다 강한 영역입니다. 얇은 선은 공기 입자가 지나온 길입니다.',
      'Cyan and amber mark regions where rotation dominates strain. Trails follow moving air parcels.')):'')+
    hint(t('격자 간격은 기체와 로터 주변 기준이며 바깥으로 갈수록 넓어집니다. 1.00×는 실시간입니다.',
      'Grid spacing applies near the aircraft and rotors and increases farther away. 1.00× means real time.'))+
    hint(t('로터는 추력 원판으로 계산합니다. 기체 성능표와 앞 모터 비교는 정상상태 추정치입니다.',
      'The flow uses actuator disks. Aircraft performance and front-off comparisons use steady estimates.'));
}
