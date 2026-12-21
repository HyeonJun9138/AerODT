import {btn,fold,check,choices,fact,hint,line,num,smart,stats} from './instruments.js';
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

export function tiltSwitch(v){
  const {t,stats:r}=v;
  if(!v.spin||!r.geometry.tilt_count)return check(t('송풍','Blower'),v.options.speed>0,'blower');
  return `<div class="fl-display-options fl-wake-head">${check(t('송풍','Blower'),v.options.speed>0,'blower')}
    ${btn('wake:sweep',v.sweep?t('틸트 정지','Stop sweep'):t('틸트 왕복','Tilt sweep'),v.sweep?'pause':'play')}</div>`;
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
  return slider('power',t('모터당 전력','Motor power'),c.power,100,'%','.1')+
    fold('drives',t('모터와 지면 효과','Motors and ground effect'),
    `<label class="fl-text fl-drive fl-wake-select">${t('구동 대상','Drives')}<select data-wake="target">${options.join('')}</select></label>
    <div class="fl-display-options">${check(t('로터 간섭','Interference'),c.interact,'wake:interact')}
      ${check(t('지면 효과','Ground effect'),c.ground,'wake:ground')}</div>`+
    (c.ground?slider('gap',t('지면 여유','Extra gap'),Math.min(c.gap,limit),limit,'m',limit<1?.001:.01):''))+
    '<div class="fl-wake-readout"></div><details class="fl-survey" hidden><summary></summary><div></div></details>'+
    `<div class="fl-display-options">${check(t('표면 압력','Pressure'),v.pressure,'pressure')}
      ${check(t('추력 벡터','Thrust vectors'),c.arrows,'wake:arrows')}</div>`+
    (v.pressure&&(o.speed>.04||v.stage?.volume?.enabled&&v.flow)?choices('wake',[
      ...(v.stage?.volume?.enabled&&v.flow?[['grid',t('3D 압력','3D pressure')]]:[]),
      ...(o.speed>.04?[['cp',t('압력계수 Cp','Pressure Cp')]]:[]),
      ['change',t('후류 영향 Δp','Wake Δp')]],v.stage?.volume?.enabled&&v.flow&&v.stage.volume.pressure?'grid':c.difference?'change':'cp'):'');
}

export function driveBar(t){
  const items=[[t('풍속','Wind'),'speed','m/s'],[t('수직 추력','Vertical thrust'),'up','N'],
    [t('전방 추력','Forward thrust'),'forward','N'],[t('입력 전력','Input power'),'kw','kW']];
  return `<div class="fl-inflight">${items.map(([label,k,unit])=>fact(label,`<output data-reading="${k}">–</output>`,unit)).join('')}</div>
    <div class="fl-footnote fl-wake-key"><span>${t('정상상태 추정 · 기체 기준','Steady estimates · body axes')}</span>
    <span>${t('드래그 회전 · 스크롤 확대','Drag to orbit · Scroll to zoom')}</span></div>`;
}

const readoutLayout=new WeakMap();
const signed=n=>n==null?'–':(n>=.0005?'+':'')+smart(n);
export function updatePowered(v){
  if(v.tab!=='tunnel'||!v.spin||!v.stage)return;
  const {t,stage}=v;
  const {result:data,busy}=stage.surface;
  const f=data?.propulsion,impact=data?.impact,slot=v.query('.fl-wake-readout');
  if(!slot)return;
  const status=busy?t('계산 중…','Updating…'):data?.failed?t('유동 계산 실패','Flow unavailable'):'';
  const table=v.query('.fl-wake-table');
  const summary=v.query('.fl-wake-summary');
  for(const key of ['speed','up','forward','kw']){
    const node=v.query('[data-reading="'+key+'"]');
    const value=f?smart(key==='speed'?f.setup.speed:f[key],1):'–';
    if(node&&node.textContent!==value)node.textContent=value;
  }
  if(!f){
    readoutLayout.delete(slot);
    slot.innerHTML=hint(status);
    if(table)table.innerHTML='';
    if(summary)summary.innerHTML='';
    return;
  }
  const hasRear=impact?.front&&f.setup.interact;
  const heading=impact?.front?t('앞 모터 정지 대비 · 정상상태','Front off comparison · steady'):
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
      (data.noWind?hint(t('무풍 · 표면 압력 변화 Δp','Still air · pressure change Δp')):'');
  }
  if(!busy)showTiltHistory(v,data);
  if(!table||!summary||!table.parentElement.open)return;
  summary.textContent=t('모터별 추정값','Motor estimates');
  const rows=f.disks.map(m=>`<tr><th scope="row">M${m.i+1}</th>
    <td>${smart(m.thrust)}</td><td>${smart(m.vi)}</td><td>${smart(m.exposure??0)}</td><td>${smart(m.pressure)}</td></tr>`).join('');
  const coverage=[wing,tail].filter(Boolean).map(s=>s.coverage);
  table.innerHTML=hint(t('화면에서 모터를 누르면 해당 회전면의 추력과 유입 변화를 확인할 수 있습니다.',
    'Pick a motor in the tunnel for its disk thrust and inflow change.'))+`<table><thead><tr><th></th><th>${t('추력','Thrust')}</th><th>${t('유도','Induced')}</th>
      <th>${t('간섭','Other')}</th><th>Δp</th></tr></thead><tbody>${rows}</tbody></table>`+
    hint(t('추력 N · 유도속도와 다른 모터에서 온 평균 유속 m/s · 회전면 평균 압력차 Pa',
      'Thrust in N, induced and other-rotor speed in m/s, mean disk pressure jump in Pa.'))+
    (f.setup.ground?line(t('최저 로터 중심 높이','Lowest hub'),smart(Math.min(...f.disks.map(m=>m.height)))+' m'):'')+
    (coverage.length?line(t('날개별 최소 유효 면적','Min. wing coverage'),num(Math.min(...coverage)*100,1)+'%'):'')+
    (f.residual>.01?hint(t('로터 유입이 수렴하지 않아 오차가 커질 수 있습니다.','Rotor inflow is not fully converged.')):'')+
    hint(t('지면 여유는 기체·회전면 안전 간격에 더하는 높이입니다. |Δp|는 같은 송풍에서 주익 또는 미익 표면의 평균 절대 압력 변화입니다.',
      'Extra gap raises the airframe above the clearance limit. |Δp| averages absolute surface changes at equal wind.'))+
    hint(t('로터 간섭은 다른 로터의 후류를 각 회전면 유입에 반영합니다. 박리·실속과 역류, 개별 블레이드 하중은 해석하지 않습니다.',
      'Interference includes other rotors in disk inflow. Separation, stall, reverse inflow and individual blade loads are unresolved.'));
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
      v.notify(v.t('허용 범위를 확인하세요.','Check the limits.')+' 0–'+el.max,true);
      return;
    }
    v.drive[key]=Number(el.value);
    const other=v.query('input[type="'+(el.type==='number'?'range':'number')+'"][data-wake="'+key+'"]');
    if(other)other.value=el.value;
  }
  v.draggingDrive=!final;
  if(final){
    v.pose();v.top();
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
