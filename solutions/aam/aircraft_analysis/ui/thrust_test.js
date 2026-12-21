import {diskPose} from './section_geometry.js';
import {btn,fold,check,choices,graph,hint,icon,line,num,smart} from './instruments.js';

// A fixed, still-air test stand. Project the current design report into
// the tunnel without advancing a mission or copying its controller state.
// electric_loads.power at zero axial speed gives P/Pmax=(T/Tmax)^(3/2).
// Using the report's thrust_weight and disk_loading preserves its density,
// motor efficiency, mass and figure of merit, even for a custom airframe.
export function hoverSetting(geometry,report){
  return {target:geometry.pusher?'lift':'all',tilt:0,power:Math.min(100,100/report.thrust_weight**1.5)};
}

export function staticThrust(d,r,{target='all',tilt=0,power=0}){
  const {motors,lift_count}=r.geometry;
  const fraction=Math.max(0,Math.min(1,power/100));
  const area=Math.PI*d.diameter_m**2/4;
  const weight=area*lift_count*r.disk_loading;
  const drives=motors.map((m,i)=>Number(target==='all'||target==='lift'&&!m.pusher||
    target==='tilt'&&m.tilt||target==='fixed'&&!m.tilt&&!m.pusher||String(i)===target));
  const count=drives.reduce((a,b)=>a+b,0);
  const speedRatio=count?Math.cbrt(fraction):0;
  const peak=r.thrust_weight*r.disk_loading;
  const pressure=peak*speedRatio**2;
  const rated=area*peak,thrust=area*pressure;
  const induced=Math.sqrt(pressure/(2*r.rho));
  let x=0,y=0;
  for(const [i,m] of motors.entries()){
    if(!drives[i])continue;
    const {s,c}=diskPose(m,tilt);
    x+=s;y+=c;
  }
  const up=y*thrust,forward=x*thrust;
  return {tilt,target,drives,count,speedRatio,pressure,thrust,induced,wake:2*induced,
    kw:count*d.motor_kw*fraction,up,forward,net:Math.hypot(up,forward),ratio:up/weight,
    rated,weight,capacity:rated*count};
}


export function targets(g,t){
  const list=[['all',t('전체 모터','All drives')]];
  if(g.pusher)list.push(['lift',t('양력 로터만','Lift rotors only')]);
  if(g.tilt_count&&g.tilt_count<g.lift_count)list.push(
    ['tilt',t('틸트 로터만','Tilting rotors only')],['fixed',t('고정 로터만','Fixed rotors only')]);
  g.motors.forEach((m,i)=>{
    const place=m.pusher?t('푸셔','Pusher'):(m.x>0?t('전방','Front'):t('후방','Rear'))+' '+
      (m.y>0?t('우측','right'):t('좌측','left'));
    list.push([String(i),'M'+(i+1)+' · '+place]);
  });
  return list;
}

export function tunnelMode(v){
  const {t}=v;
  const modes=[['tunnel',t('공력 시험','Aero')],['thrust',t('추력 시험','Thrust')]];
  if(v.stage)modes.splice(1,0,['powered',t('송풍 + 추력','Wind + thrust')]);
  if(v.book?.directional_wind)modes.push(['airborne',t('비행 + 바람','Flight + wind')]);
  return choices('tab',modes,v.tab==='tunnel'&&v.spin?'powered':v.tab,'fl-test-mode');
}

// Keep the newton input usable for both small drones and passenger aircraft.
// The exact full-scale tick maps back to full power even after formatting.
function setting(value,key,limit){
  const digits=key==='thrust'?(limit<10?3:limit<100?2:1):
    key==='power'&&value>0&&value<1?3:1;
  return Number(value.toFixed(digits));
}
export function powerSetting(requested,rated){
  if(!(rated>0&&requested>0))return 0;
  if(requested>=Math.min(rated,setting(rated,'thrust',rated)))return 100;
  return 100*(requested/rated)**1.5;
}
function sweepTitle(s,t){
  if(s.auto)return t('일시 정지','Pause');
  if(s.paused)return t('계속','Resume');
  return t('0 → 100% 시험','0 → 100% sweep');
}
function slider(key,label,value,limit,unit){
  const max=setting(limit,key,limit),now=setting(value,key,limit);
  const step=key==='thrust'?'any':'.1';
  return `<div class="fl-field"><label for="fl-test-${key}">${label}</label>
    <input type="range" min="0" max="${max}" value="${now}" step="${step}" aria-label="${label}" data-stand="${key}">
    <div><input type="number" inputmode="decimal" id="fl-test-${key}" min="0" max="${max}" step="any"
      value="${now}" data-stand="${key}"><span>${unit}</span></div></div>`;
}

function thrustPlot(v){
  const {t,d,stats:r,stand}=v;
  const peak=staticThrust(d,r,{...stand,power:100});
  const profile=n=>Array.from({length:51},(_,i)=>n*(i/50)**(2/3));
  return graph(t('전력에 따른 추력','Thrust vs. input power'),[profile(peak.up),profile(peak.forward)],{
    unit:'N',ends:['0%','100%'],x:t('모터당 전력','Power per motor'),labels:[t('수직','Vertical'),t('전방','Forward')],
    cursor:true});
}

export function thrustPanel(v){
  const {t,stats:r,stand:s}=v,g=r.geometry;
  const options=targets(g,t).map(([id,label])=>`<option value="${id}" ${s.target===id?'selected':''}>${label}</option>`);
  const load=staticThrust(v.d,r,s);
  const readings=[[t('압력차','Disk Δp'),'pressure','Pa'],[t('회전면 유속','Disk inflow'),'inlet','m/s'],
    [t('후류 속도','Far wake'),'wake','m/s']];
  const select=`<label class="fl-text fl-drive">${t('구동 대상','Drives')}<select data-stand="target">${options.join('')}</select></label>`;
  const sweep=v.stage?btn('load:sweep',sweepTitle(s,t),
    s.auto?'pause':'play','fl-accent'):'';
  return tunnelMode(v)+select+
    slider('power',t('입력 전력','Input power'),s.power,100,'%')+
    slider('thrust',t('모터당 추력','Thrust per motor'),load.thrust,load.rated,'N')+
    (g.tilt_count?slider('tilt',t('틸트 각도','Tilt angle'),s.tilt,90,'°'):'')+
    `<div class="fl-loads">${btn('load:stop',t('정지','Stop'))}
      ${btn('load:hover',t('호버','Hover'),'', '',r.thrust_weight<1?'disabled':'')}
      ${btn('load:max',t('최대','Max'))}${sweep}</div>`+
    (v.stage?choices('tracer',[['line',t('유선','Traces')],['smoke',t('연무','Smoke')],['off',t('흐름 끄기','Hide flow')]],
        v.flow?v.flowStyle:'off')+
      '<div class="fl-display-options">'+check(t('추력 벡터','Thrust vectors'),s.arrows,'load:arrows')+
      check(t('회전면 압력차','Disk Δp'),s.diskPressure,'load:diskPressure')+'</div>'+
      (v.flow?hint(t('후류의 청록과 주황은 로터 축을 기준으로 서로 반대 방향의 회전입니다.','Cyan and amber mark opposite rotations about the rotor axis.')):''):'')+
    fold('static',t('추력 곡선과 상세 결과','Thrust curve and details'),`<dl class="fl-stats">${readings.map(([label,key,unit])=>
      `<div><dt>${label}</dt><dd><span data-reading="${key}"></span><small>${unit}</small></dd></div>`).join('')}</dl>
    <div class="fl-thrust-plot">${thrustPlot(v)}</div>`+
    line(t('수직 추력 / 중량','Vertical thrust / weight'),'<span data-reading="ratio"></span>')+
    line(t('모터당 최대 추력','Max thrust per motor'),smart(load.rated)+' N')+
    line(t('공기 밀도','Air density'),num(r.rho,3)+' kg/m³')+
    (v.stage?hint(t('회전면을 눌러 모터 하나를 선택하세요. 한 번 더 누르면 전체 모터로 돌아갑니다.',
      'Select a rotor in the 3D view to isolate it. Select it again to run all motors.')):'')+
    hint(t('송풍을 끈 고정대에서 모터별 정상 추력을 추정합니다. 호버는 양력 로터를 수직으로 놓고 기체 중량에 맞춥니다.',
      'Steady estimates on a fixed stand in still air. Hover sets vertical lift equal to aircraft weight.'))+
    hint(t('후류 속도는 장애물이 없는 먼 하류의 이론값입니다. 지면 효과와 로터 간 간섭은 추력에 반영하지 않습니다.',
      'Far-wake speed assumes unobstructed flow. The thrust estimate excludes ground effect and rotor interference.')));
}


// Moving the sweep cursor updates the existing labels and WebGL uniforms.
// Leave the range input in place, including its pointer capture and focus.
export function showThrust(v,replot=false){
  if(v.tab!=='thrust'||!v.stats)return;
  const {stand:s,t}=v,load=staticThrust(v.d,v.stats,s);
  v.stage?.setThrust(load,s.arrows,s.diskPressure);
  const fields={inlet:smart(load.induced),wake:smart(load.wake),
    ratio:num(load.ratio,2)+' ×',pressure:smart(load.pressure),
    net:smart(load.net),up:smart(load.up),forward:smart(load.forward),kw:smart(load.kw)};
  for(const node of v.root.querySelectorAll('[data-reading]')){
    const text=fields[node.dataset.reading];
    if(node.textContent!==text)node.textContent=text;
  }
  for(const el of v.root.querySelectorAll('[data-stand]')){
    if(el===v.document.activeElement&&el.type==='number'&&!s.auto)continue;
    const key=el.dataset.stand;
    const value=key==='target'?s.target:String(setting(key==='thrust'?load.thrust:s[key],key,load.rated));
    if(el.value!==value)el.value=value;
  }
  const plot=v.query('.fl-thrust-plot');
  if(plot){
    if(replot)plot.innerHTML=thrustPlot(v);
    plot.querySelector('.fl-cursor').setAttribute('transform','translate('+(2+2.91*s.power)+' 0)');
  }
  const sweep=v.query('[data-do="load:sweep"]');
  const state=s.auto?'running':s.paused?'paused':'ready';
  if(sweep&&sweep.dataset.sweep!==state){
    sweep.dataset.sweep=state;
    sweep.innerHTML=icon(s.auto?'pause':'play')+sweepTitle(s,t);
  }
}

export function thrustBar(t,interactive){
  const values=[[t('합력','Resultant'),'net','N'],[t('수직','Vertical'),'up','N'],[t('전방','Forward'),'forward','N'],[t('소비 전력','Power'),'kw','kW']];
  return '<div class="fl-inflight">'+values.map(([label,key,unit])=>
    `<div class="fl-fact"><span>${label}</span><b data-reading="${key}"></b><small>${unit}</small></div>`).join('')+'</div>'+
    `<div class="fl-footnote"><span>${icon('info')}${t('정지 공기 · 정적 추력 추정','Still air · Static thrust estimate')}</span>
      ${interactive?'<span>'+t('회전면 선택 · 한 번 더 누르면 전체 구동','Select one rotor · Select again for all')+'</span>':''}</div>`;
}

export function adjustStand(v,el,final){
  const {stand:s,t}=v,key=el.dataset.stand;
  if(!s||key==='target'&&!final)return;
  if(el.type==='number'&&!final){
    if(s.auto){s.auto=false;s.paused=true;showThrust(v);}
    return;
  }
  if(key==='target')s.target=el.value;
  else if(key==='tilt'||key==='power'||key==='thrust'){
    const load=key==='thrust'?staticThrust(v.d,v.stats,s):null;
    if(!el.value||!el.validity.valid){
      el.value=setting(load?.thrust??s[key],key,load?.rated);
      v.notify(t('허용 범위를 확인하세요.','Check the limits.')+' 0–'+el.max,true);
      return;
    }
    if(load)s.power=powerSetting(Number(el.value),load.rated);
    else s[key]=Number(el.value);
  }else return;
  s.auto=s.paused=false;
  showThrust(v,key==='tilt'||key==='target');
}

export function changeLoad(v,action){
  const s=v.stand;
  if(action==='sweep'){
    if(!s.auto&&!s.paused)s.power=0;
    s.paused=s.auto;
    s.auto=!s.auto;
  }else if(action==='arrows'||action==='diskPressure'){
    s[action]=!s[action];
    v.query('[data-do="load:'+action+'"]').setAttribute('aria-checked',String(s[action]));
    v.top();v.pose();
    return;
  }else{
    s.auto=s.paused=false;
    if(action==='hover')Object.assign(s,hoverSetting(v.stats.geometry,v.stats));
    else s.power=action==='max'?100:0;
  }
  showThrust(v,action==='hover');
}

