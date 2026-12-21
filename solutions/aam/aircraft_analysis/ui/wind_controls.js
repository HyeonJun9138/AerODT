import {choices} from './instruments.js';

const sources={
  front:[0,0,'앞','Front'],rear:[180,0,'뒤','Rear'],
  left:[-90,0,'왼쪽','Left'],right:[90,0,'오른쪽','Right'],
  above:[0,90,'위','Top'],below:[0,-90,'아래','Bottom']
};
const axes=['azimuth','elevation'];
function selected({azimuth,elevation}){
  return Object.keys(sources).find(key=>{
    const [yaw,pitch]=sources[key];
    return elevation===pitch&&(Math.abs(pitch)===90||azimuth===yaw||yaw===180&&azimuth===-180);
  });
}

export function inletLabel(t,inlet){
  const name=sources[selected(inlet)];
  if(name)return t(name[2]+'에서 송풍','From '+name[3].toLowerCase());
  const {azimuth:y,elevation:p}=inlet;
  return [y?t(y<0?'좌':'우',y<0?'L':'R')+Math.abs(y)+'°':'',
    p?t(p<0?'아래':'위',p<0?'Down':'Up')+Math.abs(p)+'°':''].filter(Boolean).join(' · ');
}

export function windControls({t,inlet},flight=false){
  function angle(axis,label,limit){
    const attrs='data-inlet="'+axis+'" min="-'+limit+'" max="'+limit+'" step="1" value="'+inlet[axis]+'"';
    return `<div class="fl-field"><label for="fl-wind-${axis}">${label}</label>
      <input type="range" ${attrs} aria-label="${label}">
      <div><input type="number" id="fl-wind-${axis}" ${attrs}><span>°</span></div></div>`;
  }
  const labels=Object.entries(sources).map(([key,[,,ko,en]])=>[key,t(ko,en)]);
  const title=t('바람이 오는 방향','Wind from');
  return `<div class="fl-inlet" role="group" aria-label="${title}">
    <div class="fl-inlet-head"><strong>${title}</strong><output>${inletLabel(t,inlet)}</output></div>
    ${choices('inlet',labels,selected(inlet),'fl-sources')}
    ${angle('azimuth',t('좌우각','Azimuth'),180)}
    ${angle('elevation',t('상하각','Elevation'),90)}
    <small>${t('왼쪽 − / 오른쪽 + · 아래 − / 위 +','Left − / right + · below − / above +')}</small>
    ${flight?'':'<p class="fl-hint" data-floor-inlet hidden>'+t('아래에서 불 때는 지면판을 내리고 지면 효과를 끕니다.',
      'Wind from below retracts the ground board and suspends ground effect.')+'</p>'}
  </div>`;
}

export function syncInlet(v){
  const box=v.query('.fl-inlet');
  if(!box)return;
  const {t}=v,flight=v.tab==='flight',inlet=flight?v.weather:v.inlet;
  const active=selected(inlet);
  box.querySelector('output').textContent=flight?inletLabel(t,inlet):
    v.options.speed>.04?inletLabel(t,inlet):t('송풍 정지','Blower off');
  for(const button of box.querySelectorAll('button')){
    button.setAttribute('aria-pressed',String(button.dataset.do==='inlet:'+active));
  }
  for(const field of box.querySelectorAll('input')){
    const angle=inlet[field.dataset.inlet];
    if(field.valueAsNumber!==angle)field.value=angle;
  }
  if(flight)return;
  const floor=v.spin&&v.options.speed>.04&&inlet.elevation<0;
  box.querySelector('[data-floor-inlet]').hidden=!floor;
  const ground=v.query('[data-do="wake:ground"]');
  if(ground){
    ground.disabled=floor;
    ground.setAttribute('aria-checked',String(!floor&&v.drive.ground));
    const handle=v.query('#fl-wake-gap')?.closest('.fl-field');
    if(handle)handle.hidden=floor;
  }
}

// These controls belong to the tunnel. Mission crosswind, altitude and
// the server's axial polar are intentionally kept out of the inlet state.
export function changeInlet(v,source,commit=true){
  const flight=v.tab==='flight',initial=flight?v.weather:v.inlet;
  let {azimuth,elevation}=initial;
  if(typeof source==='string'){
    if(!Object.hasOwn(sources,source))return;
    [azimuth,elevation]=sources[source];
  }else{
    if(!commit&&source.type==='number')return;
    const axis=source.dataset.inlet;
    if(!axes.includes(axis))return;
    if(!source.validity.valid||!Number.isFinite(source.valueAsNumber)){
      source.value=initial[axis];
      v.notify(v.t('각도를 확인하세요.','Check the angle.')+' '+source.min+'° – '+source.max+'°',true);
      return;
    }
    if(axis==='azimuth')azimuth=source.valueAsNumber;
    else elevation=source.valueAsNumber;
  }
  if(flight){
    Object.assign(v.weather,{azimuth,elevation});
    syncInlet(v);
    if(commit)v.resetWeather();
    return;
  }
  v.inlet={azimuth,elevation};
  v.stats={...v.stats,tunnel:{...v.stats.tunnel,inlet:v.inlet}};
  v.stage?.update(v.stats);
  syncInlet(v);
  v.draggingInlet=!commit;
  if(commit){
    v.pose();v.top();
    if(!v.spin)v.bottom();
  }
}
