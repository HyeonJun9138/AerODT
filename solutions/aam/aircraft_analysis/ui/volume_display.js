import {volumeGrid} from './volume_grid.js';
import {lineTints,cloudTints} from './volume_trails.js';
import {fold,hint,line,num} from './instruments.js';

function gridLabel(t,volume,n){
  if(!n)return t('끄기, 기본 유선','Off, basic flow');
  const {grid,inputs}=volume.solver??{};
  if(!grid?.bounds||!inputs)return t('기체 기준','Airframe')+' 1/'+n;
  const g=volumeGrid(n,grid.bounds),mm=1000*inputs.span/n;
  return num(mm,mm<10?1:0)+' mm, '+num(g.width*g.height,0)+t('셀',' cells');
}

// The worker obtains the actual outer extents after the control mounts.
// Refresh labels in place so the panel keeps its focus and scroll offset.
export function labelGrid(t,volume,select){
  if(!select)return;
  for(const item of select.options)item.textContent=gridLabel(t,volume,Number(item.value));
}

export function gridOptions(t,volume){
  if(!volume)return '';
  if(!volume.supported)return hint(t('3D 격자 계산 불가, 기본 유선 모형','No 3D grid on this device, basic flow model'));
  const value=volume.enabled?volume.resolution:0;
  const options=[0,48,72,96,128].map(n=>{
    const label=gridLabel(t,volume,n);
    return `<option value="${n}" ${value===n?'selected':''}>${label}</option>`;
  });
  return `<label class="fl-text fl-drive fl-subject">${t('GPU 3D 격자','GPU 3D grid')}
    <select data-choice="volume">${options.join('')}</select></label>`;
}

// A true minus sign, as on the pressure scale beside the readouts.
const minus=text=>text.replace('-','−');
const signed=(x,n)=>minus((x>0?'+':'')+num(x,n));

// Readouts of the running grid as [key, label, value, unit], in the order
// shown. Wing and tail are running means; a single step is too unsteady.
export function volumeGauges(t,volume){
  if(!volume?.active)return [];
  const {readings:r,seconds}=volume,rate=volume.solver?.rate;
  const items=[['time',t('유동 시간','Flow time'),num(seconds,1),'s']];
  if(rate)items.push(['rate',t('계산 속도','Speed'),num(rate,2),'×']);
  if(r?.wing!=null)items.push(['wing',t('주익 압력차','Wing Δp'),minus(num(r.wingMean??r.wing,0)),'Pa']);
  if(r?.tail!=null)items.push(['tail',t('미익 압력차','Tail Δp'),minus(num(r.tailMean??r.tail,0)),'Pa']);
  if(r?.through!=null)items.push(['through',t('뒤 로터 통과 속도','Rear disk flow'),num(r.through,1),'m/s']);
  if(r?.thrust!=null)items.push(['thrust',t('뒤 로터 추력','Rear thrust'),num(r.thrust/1000,2),'kN']);
  if(r?.thrust!=null&&r.alone)items.push(['alone',t('단독 로터 대비','vs. isolated'),signed(100*(r.thrust/r.alone-1),0),'%']);
  return items;
}

export function volumeLegend(t,volume){
  const items=volumeGauges(t,volume);
  return items.length?'<b>GPU 3D</b>'+items.map(([key,label,value,unit])=>
    `<span data-gauge="${key}"><small>${label}</small><strong>${value}</strong> ${unit}</span>`).join(''):'';
}

// Called several times a second. Rebuild only when the set of readouts
// changes, otherwise write only the numbers that moved.
export function showGauges(node,t,volume){
  const items=volumeGauges(t,volume),keys=items.map(item=>item[0]).join();
  if(node.dataset.gauges!==keys){
    node.dataset.gauges=keys;
    node.innerHTML=volumeLegend(t,volume);
    return;
  }
  for(const [key,,value] of items){
    const out=node.querySelector('[data-gauge="'+key+'"] strong');
    if(out.textContent!==value)out.textContent=value;
  }
}

// Colour key of what the grid draws in the view. A line is the path
// of air released at one place, from the parcels the solver actually
// sends out for the chosen region. The cloud is a different display.
// It marks vortices wherever they are, in two colours for the two
// senses of rotation.
export function flowKeys(t,volume,{rake,wind,powered}){
  const {kinds=[],cloud}=volume?.solver??{};
  const rgb=c=>'rgb('+c.map(v=>Math.round(255*v)).join(' ')+')';
  const keys=[];
  if(kinds.includes(0))keys.push(['free',wind?t('풍동 기류','Tunnel flow'):t('주변 공기','Ambient air')]);
  if(kinds.includes(3))keys.push(['free',t('붐 주변 기류','Flow around the arms')]);
  if(kinds.includes(1))keys.push(['surface',rake==='tail'?t('꼬리날개 표면 기류','Tail surface flow'):
    rake==='wing'?t('주익 표면 기류','Wing surface flow'):t('날개 표면 기류','Wing and tail surface flow')]);
  if(kinds.includes(2))keys.push(['rotor',!powered?t('로터 통과 기류','Flow through the rotors'):
    rake==='front'?t('앞 로터 후류','Front rotor wake'):t('로터 후류','Rotor wake')]);
  const list=keys.map(([tint,label])=>({label,colour:rgb(lineTints[tint])}));
  if(cloud?.visible)list.push({label:t('와류, 색은 회전 방향','Vortices, colour by rotation'),
    colours:[rgb(cloudTints.minus),rgb(cloudTints.plus)]});
  return list;
}

// What the grid is good for and where it stops, from checks of one
// actuator disk against momentum theory and of a flat wing against
// finite-wing theory on all four grid sizes.
export function volumeNote(t){
  return fold('grid-method',t('계산 방식','Method'),
    line(t('로터','Rotors'),t('추력 원판','Actuator disks'))+
    line(t('원판 통과 속도 오차, 제자리 비행','Disk flow error, hover'),t('운동량 이론 대비 +7~12 %','+7 to 12% of momentum theory'))+
    line(t('원판 통과 속도 오차, 전진과 측풍','Disk flow error, forward and edgewise'),t('5 % 이내','within 5%'))+
    line(t('주익과 미익 압력차','Wing and tail pressure'),t('유한 날개 이론의 50~75 %','50 to 75% of finite-wing theory'))+
    line(t('격자 간격','Grid spacing'),t('기체 주변 기준','near the aircraft'))+
    line(t('기체 성능과 앞 모터 비교','Performance and front-off comparison'),t('정상상태 추정','steady estimates')));
}
