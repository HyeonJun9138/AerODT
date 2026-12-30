import {fold,check,hint,line,num,smart,stats} from './instruments.js';
import {showTiltHistory} from './tilt_survey.js';
import {targets} from './thrust_test.js';
import {rotorSetup} from './powered_wake.js';
import {chamber} from './section_geometry.js';

export function defaultDrive(d){
  return {target:'all',power:65,ground:true,interact:true,arrows:false,
    gap:Number((d.diameter_m*.05).toFixed(3)),difference:true};
}

function slider(key,label,value,limit,unit,step){
  return `<div class="fl-field"><label for="fl-wake-${key}">${label}</label>
    <input type="range" min="0" max="${limit}" value="${value}" step="${step}" aria-label="${label}" data-wake="${key}">
    <div><input type="number" inputmode="decimal" id="fl-wake-${key}" min="0" max="${limit}" step="any"
      value="${value}" data-wake="${key}"><span>${unit}</span></div></div>`;
}

export function poweredControls(v){
  const {t,d,options:o,stats:r,drive:c}=v;
  const g=r.geometry,set=rotorSetup(d,r,o.tilt,o.alpha*Math.PI/180,c);
  const limit=Math.max(0,Math.floor((-chamber.deck-set.safe)*set.b*1000)/1000);
  const list=targets(g,t);
  if(set.hubs.some(m=>m.front)&&set.hubs.some(m=>!m.front)){
    list.splice(1,0,['front',t('앞 모터만','Front only')],['rear',t('뒤 모터만','Rear only')]);
  }
  const options=list.map(([id,label])=>`<option value="${id}" ${c.target===id?'selected':''}>${label}</option>`);
  return slider('power',t('모터 출력','Motor power'),c.power,100,'%','.1')+
    fold('drives',t('모터와 지면 효과','Motors and ground effect'),
    `<label class="fl-text fl-drive fl-wake-select">${t('구동 대상','Drives')}<select data-wake="target">${options.join('')}</select></label>
    <div class="fl-display-options">${check(t('로터 간섭','Interference'),c.interact,'wake:interact')}
      ${check(t('지면 효과','Ground effect'),c.ground,'wake:ground')}</div>`+
    (c.ground?slider('gap',t('지면 여유','Extra gap'),Math.min(c.gap,limit),limit,'m',limit<1?.001:.01):''));
}

// What the running motors do: beside the run without them, by the angle of the tilt, and motor by motor.
export function motorResults({t}){
  return '<section class="fl-part"><h3>'+t('모터의 영향','Effect of the motors')+'</h3><div class="fl-wake-readout"></div>'+
    '<details class="fl-survey" hidden><summary></summary><div></div></details>'+
    '<details class="fl-rotor-results fl-fold" data-fold="rotor"><summary class="fl-wake-summary">'+t('모터별 추정값','Motor estimates')+
    '</summary><div class="fl-wake-table"></div></details></section>';
}

const readoutLayout=new WeakMap();
const signed=n=>n==null?'–':(n>=.0005?'+':'')+smart(n);
export function updatePowered(v){
  if(v.tab!=='tunnel'||!v.spin||!v.stage)return;
  const {t,stage}=v;
  const {result:data,busy}=stage.surface;
  const f=data?.propulsion,impact=data?.impact,slot=v.query('.fl-wake-readout');
  const status=busy?t('계산 중…','Updating…'):data?.failed?t('유동 계산 실패','Flow unavailable'):'';
  const table=v.query('.fl-wake-table');
  const summary=v.query('.fl-wake-summary');
  for(const key of ['speed','up','forward','kw']){
    const node=v.query('[data-reading="'+key+'"]');
    const value=f?smart(key==='speed'?f.setup.speed:f[key],1):'–';
    if(node&&node.textContent!==value)node.textContent=value;
  }
  if(!slot)return;
  if(!f){
    readoutLayout.delete(slot);
    slot.innerHTML=hint(status);
    if(table)table.innerHTML='';
    return;
  }
  const hasRear=impact?.front&&f.setup.interact;
  const heading=impact?.front?t('앞 모터 정지 대비, 정상상태','Front off comparison, steady'):
    t('모터를 껐을 때와 비교','Compared with motors off');
  const wing=impact?.wing,tail=impact?.tail;
  const columns=[];
  if(wing||tail)columns.push([t('주익 |Δp|','Wing |Δp|'),smart(wing?.mean),'Pa'],
    [t('미익 |Δp|','Tail |Δp|'),smart(tail?.mean),'Pa']);
  if(hasRear)columns.push([t('뒤 유입 변화','Rear ΔV'),smart(impact.incoming,2),'m/s']);
  if(columns.length<3&&hasRear)columns.push([t('뒤 추력 변화','Rear ΔT'),signed(impact.thrust),'N']);
  if(columns.length<3)columns.push([t('최대 유도속도','Peak inflow'),smart(f.peak),'m/s']);
  if(columns.length<3)columns.push([t('합성 추력','Net thrust'),smart(f.net),'N']);
  if(columns.length<3)columns.push([t('회전면 Δp','Peak disk Δp'),smart(Math.max(...f.disks.map(m=>m.pressure))),'Pa']);
  const rear=hasRear&&(wing||tail)?signed(impact.thrust)+' N':'';
  const layout=[heading,status,!!rear,data.noWind,...columns.map(c=>c[0])].join('|');
  if(readoutLayout.get(slot)===layout){
    // Keep the labels and units in place across consecutive angles.
    slot.querySelectorAll('dd').forEach((n,i)=>{
      if(n.firstChild.data!==columns[i][1])n.firstChild.data=columns[i][1];
    });
    if(rear)slot.querySelector('.fl-line b').textContent=rear;
  }else{
    readoutLayout.set(slot,layout);
    slot.innerHTML=`<div class="fl-wake-title"><b>${heading}</b><span>${status}</span></div>`+
      stats(columns)+(rear?line(t('뒤 로터 합산 추력 변화','Rear thrust change'),rear):'')+
      (data.noWind?hint(t('무풍, 표면 압력 변화 Δp','Still air, pressure change Δp')):'');
  }
  if(!busy)showTiltHistory(v,data);
  if(!table||!summary||!table.parentElement.open)return;
  const rows=f.disks.map(m=>`<tr><th scope="row">M${m.i+1}</th>
    <td>${smart(m.thrust)}</td><td>${smart(m.vi)}</td><td>${smart(m.exposure??0)}</td><td>${smart(m.pressure)}</td></tr>`).join('');
  const coverage=[wing,tail].filter(Boolean).map(s=>s.coverage);
  table.innerHTML=`<table><thead><tr><th></th><th>${t('추력','Thrust')} (N)</th><th>${t('유도','Induced')} (m/s)</th>
      <th>${t('간섭','Other')} (m/s)</th><th>Δp (Pa)</th></tr></thead><tbody>${rows}</tbody></table>`+
    (f.setup.ground?line(t('최저 로터 중심 높이','Lowest hub'),smart(Math.min(...f.disks.map(m=>m.height)))+' m'):'')+
    (coverage.length?line(t('날개별 최소 유효 면적','Min. wing coverage'),num(Math.min(...coverage)*100,1)+'%'):'')+
    (f.residual>.01?hint(t('로터 유입 미수렴, 오차 증가 가능','Rotor inflow not converged, larger error possible')):'')+
    line(t('해석 제외','Not modelled'),t('박리, 실속, 역류, 블레이드별 하중','Separation, stall, reverse inflow, blade loads'));
}

export function changeDrive(v,el,final){
  const key=el.dataset.wake;
  if(key==='target'){
    if(!final)return;
    v.drive.target=el.value;
  }else{
    if(!['power','gap'].includes(key)||el.type==='number'&&!final)return;
    if(!el.value||!el.validity.valid){
      el.value=Math.min(v.drive[key],Number(el.max));
      v.notify(v.t('허용 범위','Limits')+' 0~'+el.max,true);
      return;
    }
    v.drive[key]=Number(el.value);
    const other=v.query('input[type="'+(el.type==='number'?'range':'number')+'"][data-wake="'+key+'"]');
    if(other)other.value=el.value;
  }
  v.draggingDrive=!final;
  if(final){
    v.pose();v.top();v.bottom();
    // Keep the power slider mounted while it is being dragged.
    if(key==='target'||key==='power'){
      const elFocus=v.document.activeElement;
      const refocus=elFocus===el;
      v.panel();
      if(refocus)v.query(el.tagName.toLowerCase()+(el.type==='range'?'[type="range"]':'')+
        '[data-wake="'+key+'"]')?.focus({preventScroll:true});
    }
  }
}
