import {airfoil,validFoil,foilPresets} from './tunnel_specimens.js';
import {choices,check,escapeText as esc,fact,num,smart,hint,line} from './instruments.js';
import {chordProfile} from './pressure_display.js';

const subjects=t=>({
  wing:t('단독 날개','Single wing'),sphere:t('구','Sphere'),cylinder:t('원기둥','Cylinder'),
  tetra:t('정사면체','Tetrahedron'),triangle:t('삼각기둥','Triangular prism'),cube:t('정육면체','Cube')
});
export function articleName(v){
  return v.piece.kind==='wing'?'NACA '+v.piece.code:subjects(v.t)[v.piece.kind];
}

export function articleSelector(v){
  if(!v.stage||v.spin)return '';
  const {piece,t}=v;
  return `<label class="fl-text fl-drive fl-subject">${t('시험 대상','Test object')}
    <select data-article="kind">
      <option value="aircraft">${esc(v.d.name)}, ${t('기체','Aircraft')}</option>
      ${Object.entries(subjects(t)).map(([id,name])=>'<option value="'+id+'" '+(piece?.kind===id?'selected':'')+'>'+name+(id==='wing'?' (NACA)':'')+'</option>').join('')}
    </select></label>`;
}

// A different scale and incidence range from an aircraft. Keep the
// specimen out of both the saved design and the authoritative trial.
export function changeArticle(v,el,commit){
  const key=el.dataset.article,{t}=v;
  if(key==='kind'){
    if(!commit)return;
    if(el.value==='aircraft'){
      v.piece=null;v.flow=true;v.flowStyle=v.tunnelStyle;
    }else{
      if(!Object.hasOwn(subjects(t),el.value))return;
      const wing=el.value==='wing';
      const last=v.examples?.[el.value];
      v.piece=last??{kind:el.value,code:'2412',speed:35,angle:wing?6:0,style:'line'};
      (v.examples??={})[el.value]=v.piece;
      v.flowStyle=v.piece.style;v.flow=true;
    }
    v.pose();v.panel();v.bottom();
    v.query('[data-article="kind"]')?.focus({preventScroll:true});
    return;
  }
  const a=v.piece;
  if(!a)return;
  if(key==='code'||key==='preset'){
    if(!commit)return;
    const code=el.value.trim();
    if(!validFoil(code)){
      el.value=a.code;
      const feedback=v.query('#fl-foil-range');
      feedback.classList.add('fl-warnings');
      feedback.textContent=t('지원하지 않는 번호, '+a.code+' 유지, 4자리 또는 210, 220, 230, 240, 250 계열, 두께 6~24%',
        'Unsupported section. Kept '+a.code+'. Use four digits or 210/220/230/240/250 with thickness 6–24%.');
      return;
    }
    a.code=code;
    v.pose();v.panel();v.bottom();
    v.query('[data-article="'+key+'"]')?.focus({preventScroll:true});
    return;
  }
  if(!['angle','speed'].includes(key)||el.type==='number'&&!commit)return;
  if(!el.validity.valid||!Number.isFinite(el.valueAsNumber)){
    el.value=a[key];v.notify(t('허용 범위','Limits')+' '+el.min+'~'+el.max,true);return;
  }
  a[key]=el.valueAsNumber;
  for(const input of v.root.querySelectorAll('[data-article="'+key+'"]'))if(input!==el)input.value=el.value;
  v.pose();v.bottom();v.top();
}

function articleField(a,key,label,min,max,step,unit){
  const attrs=`data-article="${key}" min="${min}" max="${max}" step="${step}" value="${a[key]}"`;
  return `<div class="fl-field"><label for="fl-piece-${key}">${label}</label>
    <input type="range" aria-label="${label}" ${attrs}>
    <div><input id="fl-piece-${key}" type="number" ${attrs}><span>${unit}</span></div></div>`;
}
function sectionInputs({piece:{code},t}){
  const list=foilPresets.includes(code)?foilPresets:[code,...foilPresets];
  const path=airfoil(code).map(([x,y])=>[(x+.5)*250+4,37-y*250].join(',')).join(' ');
  return `<div class="fl-foil">
    <svg viewBox="0 0 258 68" role="img" aria-label="NACA ${code}">
      <path d="M4 37H254" stroke="currentColor" opacity=".5" stroke-dasharray="3 4"/>
      <polygon points="${path}" fill="currentColor" fill-opacity=".1" stroke="currentColor" stroke-width="1.1"/>
    </svg>
    <label class="fl-text">${t('추천 단면','Sections')}<select data-article="preset">
    ${list.map(id=>'<option value="'+id+'" '+(id===code?'selected':'')+'>NACA '+id+'</option>').join('')}</select></label>
    <label class="fl-text">${t('번호 직접 입력','Custom code')}<input type="text" inputmode="numeric" data-article="code"
      maxlength="5" pattern="[0-9]{4,5}" value="${code}" aria-describedby="fl-foil-range"></label>
    </div><small id="fl-foil-range" class="fl-hint" role="status">${t('4자리 또는 210, 220, 230, 240, 250 계열, 두께 6~24%',
    'Four digits or 210/220/230/240/250, thickness 6–24%')}</small>`;
}
export function specimenPanel(v){
  const {t,piece:a}=v,wing=a.kind==='wing';
  const pitch=wing?t('받음각','Angle of attack'):t('회전 각도','Pitch');
  return articleSelector(v)+(wing?sectionInputs(v):'')+articleField(a,'speed',t('풍속','Wind'),0,90,1,'m/s')+
    (['sphere','cylinder'].includes(a.kind)?'':articleField(a,'angle',pitch,wing?-20:-90,wing?24:90,.5,'°'))+
    choices('tracer',[['line',t('유선','Lines')],['smoke',t('연무','Smoke')],['off',t('끄기','Off')]],
      v.flow?v.flowStyle:'off','fl-flow-style')+
    check(t('표면 압력 (Cp)','Surface pressure (Cp)'),v.pressure,'pressure')+
    '<div class="fl-piece-summary"></div>'+
    '<details class="fl-fold" data-fold="sample"><summary>'+t('계산 기준과 상세 결과','Model and details')+
    '</summary><div class="fl-piece-result"></div></details>';
}
export function specimenReadings(v){
  const {t,piece:a}=v,{solution:s}=v.stage.rig;
  const q=.5*v.stats.rho*a.speed*a.speed,wing=a.kind==='wing',hasWind=q>0;
  const cells=[[t('풍속','Wind'),num(a.speed,0),'m/s'],[t('동압','Dynamic pressure'),smart(q),'Pa']];
  if(wing)cells.push([t('받음각','Incidence'),num(a.angle),'°'],[t('단면 양력계수 (정상)','Steady section lift'),hasWind?num(s.cl,2):'–','Cl']);
  else cells.push([t('기준 길이','Reference'),1,'m'],[t('공기 밀도','Density'),num(v.stats.rho,3),'kg/m³']);
  const node=v.query('.fl-piece-result'),summary=v.query('.fl-piece-summary');
  if(node&&summary){
    const model=v.stage.wake.grid;
    summary.innerHTML=!hasWind?hint(t('송풍 정지','Blower off')):v.wakeEnabled?
      line(t('2D 모형 레이놀즈수','2D model Reynolds number'),model?.re??'–'):
      '';
    if(wing&&hasWind&&Math.abs(a.angle)>=12)summary.innerHTML+=hint(t('큰 받음각, 실속 미반영','High incidence, stall not modelled'));
    node.innerHTML=(wing&&hasWind?chordProfile(t,s.profile):'')+
      line(t('크기','Size'),wing?t('시위 1 m, 폭 4 m','1 m chord, 4 m span'):a.kind==='sphere'?t('지름 1 m','1 m diameter'):t('기준 길이 1 m','1 m reference length'))+
      line(t('표면 압력','Surface pressure'),a.kind==='sphere'?t('3차원 포텐셜 유동','Potential flow around a sphere'):t('단면 패널법','Section panels'))+
      line(t('후류','Wake'),t('저레이놀즈수 2D 모형','Low-Re 2D model'));
  }
  return '<div class="fl-inflight">'+cells.map(c=>fact(...c)).join('')+'</div>';
}
