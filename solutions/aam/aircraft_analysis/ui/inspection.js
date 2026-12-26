import {endpoint,fold,escapeText as esc,num,smart,icon,btn,ico,choices,stats,line,field,graph,
  layoutNames,inputs,warnings,stages,designValue} from './instruments.js';

import {articleSelector,specimenPanel} from './test_article.js';
import {windControls} from './wind_controls.js';
import {weatherInputs,flightReadings,flightMoment} from './flight_wind.js';
import {tunnelMode,thrustPanel} from './thrust_test.js';
import {tiltSwitch,poweredControls} from './powered_controls.js';
import {visualization} from './pressure_display.js';
import {designSheets,isStudy,canApply} from './design_comparison.js';

const selected=(a,b)=>a===b?'selected':'';
const disabled=b=>b?'disabled':'';
const heading=(title,action='')=>`<div class="fl-heading"><h2>${title}</h2>${action}</div>`;
const block=(label,body)=>`<section class="fl-block"><h3>${label}</h3>${body}</section>`;
const airframes=(v)=>layoutNames(v.t);
const fields=(v,keys)=>keys.map(key=>field(v,key)).join('');
const packs=(v)=>fields(v,['elevation','temp']);
const tstamp=(saved,lang)=>new Date(saved).toLocaleString(lang,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
function alertBox(v){
  const {t,stats:r}=v,words=warnings(t);
  return r.warnings.length?`<div class="fl-warnings">${r.warnings.map(k=>`<p>${icon('info',15)}${words[k]??k}</p>`).join('')}</div>`:'';
}
const tableData=(value,n,unit='')=>value==null?'–':num(value,n)+unit;

// The aircraft in the tunnel: the own designs first, then the starting shapes of 설계.
export function picker(v){
  const {t,d,preset,book,scope}=v;
  const all=book.presets.filter(p=>scope==='all'||(scope==='people')===!!p.design.seats);
  const card=(key,item,picture,under,current)=>`<button type="button" class="fl-preset" data-do="${key}:${item.id}" aria-pressed="${current}">
    <img src="${picture}" alt="" decoding="async" loading="lazy">
    <span class="fl-preset-label">${esc(item.design.name)}</span>
    <small>${esc(under)}</small>${current?icon('check',14):''}
  </button>`;
  const ready=p=>card('preset',p,`${endpoint}presets/${p.id}.png`,p[v.lang],p.id===preset);
  const stock=all.filter(p=>p.design.shell).sort((a,b)=>Number(b.id.startsWith('kp2'))-Number(a.id.startsWith('kp2')));
  const study=all.filter(p=>!p.design.shell);
  const grid=entries=>'<div class="fl-presets">'+entries.join('')+'</div>';
  const own=book.designs;
  return heading(t('기체 선택','Aircraft'),btn('designer',t('형상 설계','Shape'),'sliders'))+
    (own.length?block(book.shared?t('공유 설계','Shared designs'):t('내 설계','My designs'),
      grid(own.map(m=>card('load',m,m.preview_url,airframes(v)[m.design.airframe]+', R'+m.revision,m.id===v.saved?.id)))):'')+
    block(t('기본 형상','Starting shapes'),
      choices('filter',[['all',t('전체','All')],['people',t('유인기','Passenger')],['uncrewed',t('무인기','Drone')]],scope)+
      grid([...stock,...study].map(ready)))+
    line(t('구동 방식','Architecture'),airframes(v)[d.airframe])+alertBox(v);
}

const finishes=[
  ['#e8f1f5','#12659f'],['#e4e2dc','#e66828'],['#263d51','#46d3d7'],
  ['#b4c4b5','#254b3c'],['#eee8e0','#a72b43'],['#282c32','#cfb376']];
function livery(v){
  const {d,t}=v;
  return `<div class="fl-finishes">${finishes.map(([s,a],i)=>`<button style="--a:${a};--s:${s}" type="button" data-do="paint:${s},${a}"
      aria-label="${t('도장','Finish')} ${i+1}" aria-pressed="${s===d.skin&&a===d.accent}"></button>`).join('')}</div>
    <div class="fl-colors">${['skin','accent'].map((k,i)=>`<label><input type="color" data-key="${k}" value="${d[k]}">
    ${i?t('포인트','Accent'):t('동체','Body')} <small>${d[k].toUpperCase()}</small></label>`).join('')}</div>`;
}
function shells(v){
  const {d,t}=v;
  const entries=v.book.presets.filter(p=>p.design.shell&&p.design.airframe===d.airframe&&p.design.seats===d.seats);
  return entries.length?'<div class="fl-shells fl-text">'+t('동체와 착륙장치','Body and gear')+choices('shell',[
    ['custom',t('맞춤형','Custom')],...entries.map(p=>[p.design.shell,esc(p.design.name)])],d.shell??'custom')+'</div>':'';
}
function component(v,key){
  const {book,d,t}=v;
  const choices=book.visual_parts?.[key];
  const body=key==='body_style';
  if(!choices?.length||(body&&(!d.seats||d.shell)))return '';
  const names=body?{
    kp2a:t('KP-2A, 바퀴','KP-2A, wheels'),kp2a_skid:t('KP-2A, 스키드','KP-2A, skids'),
    urban:t('NASA 쿼드, 스키드','NASA Quad, skids'),cruise:t('NASA 순항형, 바퀴','NASA L+C, wheels'),
    tilt:t('NASA 틸트, 바퀴','NASA Tilt, wheels')
  }:{
    kp2a:t('KP-2A, 5엽','KP-2A, 5 blades'),kp2c:t('KP-2C, 2엽','KP-2C, 2 blades'),
    urban:t('NASA 쿼드, 4엽','NASA Quad, 4 blades'),tilt:t('NASA 틸트, 8엽','NASA Tilt, 8 blades')
  };
  const label=body?t('동체와 착륙장치','Body and gear'):t('프로펠러 형상','Propeller shape');
  const options=choices.filter(k=>Object.hasOwn(names,k)).map(k=>
    `<option value="${k}" ${selected(k,d[key])}>${names[k]}</option>`).join('');
  return `<label class="fl-text">${label}<select data-choice="${key}">
    <option value="">${t('기체 기본값','Aircraft default')}</option>${options}</select></label>`;
}
function geometry(v){
  const {d,t,stats:r,options:o}=v,g=r.geometry;
  const configs=Object.entries(airframes(v)).map(([key,label])=>`<option value="${key}" ${selected(key,d.airframe)}>${label}</option>`).join('');
  let detail='';
  if(v.part==='body'){
    detail=`<label class="fl-text">${t('기체명','Name')}<input data-key="name" maxlength="32" type="text" value="${esc(d.name)}"></label>`+
      `<label class="fl-text">${t('추진 배치','Configuration')}<select data-choice="layout">${configs}</select></label>`+
      shells(v)+component(v,'body_style')+fields(v,['seats','mtow_kg','length_m','width_m','cg_pct',...(!g.wing?['span_m']:[])])+
      block(t('질량 배분','Mass budget'),budget(v))+
      block(t('관성 모멘트 (kg·m²)','Moments of inertia (kg·m²)'),stats(g.inertia.map((value,i)=>[['Ixx','Iyy','Izz'][i],smart(value)])));
  }else if(v.part==='wing'){
    detail=fields(v,['span_m','area_m2','wing_pct','wing_height','sweep_deg','incidence_deg','dihedral_deg','tail_ratio','fin_ratio'])+
      stats([[t('가로세로비','Aspect ratio'),num(r.coefficients.ar,2)],[t('평균 시위','Mean chord'),smart(g.chord_m),'m'],
        [t('정적 여유','Static margin'),num(r.coefficients.sm*100),'%']]);
  }else if(v.part==='power'){
    detail=line(t('전기 모터','Electric motors'),g.motors.length+t('개',' drives'))+
      component(v,'blade_set')+
      fields(v,['diameter_m','motor_kw','battery_kwh','cruise_mps',...(g.tilt_count?['tilt_rate']:[])])+
      stats([[t('총 출력','Peak power'),smart(g.motors.length*d.motor_kw),'kW'],[t('호버 출력','Hover'),smart(r.hover_kw),'kW'],
        [t('회전면 간격','Blade gap'),smart(r.gap_m),'m']]);
  }else detail=livery(v);
  const goal=choices('goal',[['range',t('항속 거리','Range')],['hover',t('체공 시간','Endurance')],['reserve',t('추력 여유','Thrust')]],o.goal);
  if(v.part==='study')return block(t('AI 최적화','AI optimization'),
      btn('run:optimize',t('최적화 시작','Start optimization'),'lab','fl-wide',!g.wing||!v.book.desain?
        `disabled title="${g.wing?t('이 서버에 DESAIN 없음','DESAIN is not on this server'):t('주익 없는 형상','No wing')}"`:'')+
      (g.wing&&v.book.desain?'':line(t('사용 조건','Needs'),g.wing?t('DESAIN 설치','DESAIN installed'):t('주익 있는 형상','A wing'))))+
      block(t('조합 비교','Trade study'),goal+btn('run:suggest',t('설계 추천','Suggest a design'),'compare','fl-wide'))+
      block(t('대기 조건','Atmosphere'),packs(v))+alertBox(v);
  return alertBox(v)+detail;
}
function budget(v){
  const {stats:r,t,d}=v;
  const names=[t('배터리','Battery'),t('탑승자','People'),t('모터','Motors'),t('구조','Structure')];
  return `<div class="fl-budget">${r.mass_budget.map((m,i)=>`<span style="--width:${100*m/d.mtow_kg}%;--slot:${i}"></span>`).join('')}</div>`+
    r.mass_budget.map((m,i)=>line(names[i],smart(m)+' kg')).join('')+
    line(t('남은 질량','Remaining'),smart(r.headroom_kg)+' kg');
}
function tunnel(v){
  const {t,stats:r,book,options:o}=v,p=r.tunnel;
  // The stability and the trim of the cruise. The tables of the whole model are step 2 of 설계.
  const analysis=r.geometry.wing?btn('run:avl',t('AVL 해석','Run AVL'),'chart','fl-wide',
    book.desain?'':`disabled title="${t('이 서버에 AVL 없음','AVL is not on this server')}"`):'';
  if(v.piece)return tunnelMode(v)+specimenPanel(v);
  const coefficients=r.geometry.wing&&p.speed>0?
    line(t('양력계수 CL','Lift coefficient CL'),num(p.cl,3))+
    line(t('항력계수 CD','Drag coefficient CD'),num(p.cd,4))+
    line(t('양항비 L/D','Lift to drag'),p.cd>0?num(p.cl/p.cd,2):'–'):'';
  const pressure=v.pressure&&v.stage?
    fold('cp',t('표면 압력 분포 (Cp)','Surface pressure (Cp)'),
      '<div class="fl-pressure-actions"></div><div class="fl-section-output"></div>'):'';
  return tunnelMode(v)+articleSelector(v)+
    tiltSwitch(v)+field(v,'speed')+field(v,'alpha')+
    (v.spin&&r.geometry.tilt_count?field(v,'tilt'):'')+
    (v.spin?poweredControls(v):'')+
    visualization(v)+
    fold('inlet',t('풍향과 자세','Wind and attitude'),windControls(v)+
      (!v.spin&&r.geometry.tilt_count?field(v,'tilt'):''))+
    pressure+
    (v.spin?'<details class="fl-rotor-results fl-fold" data-fold="rotor"><summary class="fl-wake-summary">'+t('모터별 추정값','Motor estimates')+
       '</summary><div class="fl-wake-table"></div></details>':'')+
    fold('polar',r.geometry.wing?t('양력과 항력 (CL / CD)','Lift and drag (CL / CD)'):t('항력과 동압','Drag and dynamic pressure'),
      line(t('기준','Basis'),t('정면 송풍, 모터 정지','Axial flow, motors off'))+coefficients+line(t('동압','Dynamic pressure'),smart(p.dynamic_pa)+' Pa')+
      (r.geometry.wing?line(t('주익 양력','Lift'),smart(p.lift_n)+' N'):'')+
      line(t('항력','Drag'),smart(p.drag_n)+' N')+
      (r.geometry.wing?
      graph(t('받음각에 따른 양력계수','Lift coefficient'),[p.polar.map(k=>k.cl)],{focus:o.alpha+12,ends:['−12°','22°'],x:'α'})+
      graph(t('날개 하중 분포','Span loading'),[p.spanload.map(k=>k.newton_m)],{unit:'N/m',ends:['L','R'],x:t('타원 근사','Elliptical')}):'')+
      analysis)+
    (r.geometry.wing?fold('wing',t('주익 조정','Wing adjustment'),fields(v,['wing_pct','wing_height','incidence_deg','dihedral_deg','sweep_deg'])):'')+
    fold('ambient',t('대기 조건과 계산 방식','Atmosphere and method'),packs(v)+line(t('공기 밀도','Air density'),num(r.rho,3)+' kg/m³')+line(t('호버 유도속도','Hover inflow'),smart(p.induced_mps)+' m/s')+
    line(t('표면 압력','Surface pressure'),t('단면 패널법','Section panels'))+line(t('후류','Wake'),t('날개 순환, 로터 유도속도','Wing circulation, rotor inflow')))+alertBox(v);
}

function flight(v){
  const {t,stats:r,book,options:o,trial}=v,names=stages(t);
  const weather=book.directional_wind,combined=!!trial?.frames[0]?.wind_ned_mps;
  const skip=r.geometry.tilt_count?[]:['transition','reverse'];
  let result='';
  if(trial){
    const s=trial.result,frames=trial.frames;
    const warning={attitude:t('자세 한계 초과','Attitude limit'),battery:t('배터리 소진','Battery empty'),lift:t('이륙 실패','Takeoff failed'),
      impact:t('높은 접지 속도','Hard touchdown'),height:t('고도 오차','Altitude error'),speed:t('순항 속도 이탈','Cruise speed error'),
      position:t('경로 이탈','Position error'),
      settling:t('접지 미완료','No touchdown'),control:t('방향 유지 실패','Heading deviation'),touch:t('예상 밖 접지','Unexpected touchdown')};
    const chartNames={altitude_m:t('고도','Height'),speed_mps:t('속도','Speed'),power_kw:t('출력','Power'),roll_deg:t('자세','Attitude')};
    const unit={altitude_m:'m',speed_mps:'m/s',power_kw:'kW',roll_deg:'°'}[v.chart];
    const extra={altitude_m:'target_m',speed_mps:combined?'airspeed_mps':'target_mps',roll_deg:'pitch_deg'}[v.chart];
    const curves=[frames.map(f=>f[v.chart])];
    if(extra)curves.push(frames.map(f=>f[extra]));
    result=`<section class="fl-result" data-outcome="${s.passed?'pass':'fail'}"><b>${s.passed?t('조건 충족','Met thresholds'):warning[s.reason]??t('한계 초과','Limit exceeded')}</b>
      <small>${trial.recorded?t('시험 기록 저장됨','Test recorded'):t('임시 설계','Draft')}, ${num(s.duration_s)} s</small></section>`+
      (combined?flightMoment(v):'')+
      choices('chart',Object.entries(chartNames),v.chart)+
      graph(chartNames[v.chart],curves,{unit,playback:true,labels:extra?(v.chart==='roll_deg'?['Roll','Pitch']:
        v.chart==='speed_mps'&&combined?[t('지상속도','Ground'),t('대기속도','Air')]:[t('측정','Measured'),t('지령','Demand')]):[],ends:['0 s',num(s.duration_s)+' s'],x:'t'})+
      fold('trial-result',t('비행 성능과 판정 기준','Performance and thresholds'),stats([[t('고도 RMS','Height RMS'),smart(s.rms_m),'m'],[t('최대 경사','Peak angle'),num(s.max_deg),'°'],
        [t('최대 출력','Peak'),smart(s.max_kw),'kW'],[t('접지 속도','Touchdown'),trial.segments.some(a=>a.stage==='landing')?num(s.impact_mps,2):'–','m/s'],
        [t('소비량','Energy'),smart(s.energy_wh),'Wh'],[t('잔여 전력','Charge'),num(s.min_soc),'%'],
        [t('최대 횡변위','Lateral travel'),smart(s.peak_cross_m),'m'],
        ...(s.pad_error_m!=null?[[t('접지 오차','Pad error'),smart(s.pad_error_m),'m']]:[]),
        ...(s.cruise_mps!=null?[[trial.case==='oei'?t('고장 후 속도','After failure'):t('순항 평균','Cruise mean'),num(s.cruise_mps),'m/s']]:[])])+
      fold('rpm',combined?t('모터별 회전수, 추력','Motor RPM, thrust'):t('실시간 모터 회전수','Motor RPM'),`<div class="fl-rpm">${r.geometry.motors.map((_,i)=>
        `<span>M${i+1}<b data-motor="${i}">–</b>${combined?'<small data-load="'+i+'"></small>':''}</span>`).join('')}</div>`));
  }
  const failure=o.case==='oei'?`<label class="fl-text">${t('고장 모터','Disabled drive')}<select data-choice="motor">
    ${r.geometry.motors.map((m,i)=>`<option value="${i+1}" ${selected(i+1,o.motor)}>M${i+1}, ${m.pusher?t('푸셔','Pusher'):
      (m.x>0?t('전방','Front'):t('후방','Rear'))+' '+(m.y>0?t('우측','right'):t('좌측','left'))}</option>`).join('')}</select></label>`:'';
  return tunnelMode(v)+
    (trial?'<details class="fl-fold" data-fold="cases"><summary>'+t('시험 조건','Conditions')+': '+names[o.case]+'</summary>':'')+
    `<div class="fl-cases">${book.cases.filter(k=>!skip.includes(k)).map(k=>btn('case:'+k,names[k],'','',`aria-pressed="${k===o.case}"`)).join('')}</div>`+
    failure+(weather?weatherInputs(v):'')+
    (trial?'</details>':'')+
    btn('run:trial',trial?t('다시 시험','Repeat test'):t('시험 시작','Start test'),'play','fl-wide fl-accent')+
    result+(combined?flightReadings(v):'')+
    fold('flight-atmosphere',weather?t('대기 조건','Atmosphere'):t('시험 조건','Flight conditions'),(weather?'':fields(v,['height','wind']))+packs(v))+
    alertBox(v)+(v.history?.length?block(t('최근 시험','Test history'),v.history.slice(0,6).map(a=>
      line(names[a.case]+', '+tstamp(a.saved,v.lang),(a.result.passed?t('통과','Pass'):t('실패','Fail'))+', '+num(a.result.duration_s)+' s')).join('')):'');
}

const compared=(head,rows)=>rows.length?`<table class="fl-compare"><thead><tr>${head.map(name=>`<th>${name}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(([label,...values])=>`<tr><th scope="row">${label}</th>${values.map(value=>`<td>${value}</td>`).join('')}</tr>`).join('')}</tbody></table>`:'';

// What AVL says of the aircraft, or what a study proposes beside what is drawn now.
export function review(v){
  const {t,d,review:{kind,data:q}}=v,a=q.before,b=q.after,proposes=kind!=='avl';
  const title={suggest:t('설계 추천','Design study'),avl:t('AVL 순항 해석','AVL cruise analysis'),optimize:t('AI 최적화','AI optimization')}[kind];
  const head=[t('항목','Item'),...(proposes?[t('현재','Now'),t('추천','Proposed')]:[t('값','Value')])];
  const metric=(label,key,n,unit='')=>[label,...(proposes?[tableData(a[key],n,unit)]:[]),tableData(b[key],n,unit)];
  const rows=kind==='suggest'?[metric(t('항속 거리','Range'),'range_km',1,' km'),metric(t('체공 시간','Endurance'),'hover_min',1,t(' 분',' min')),
      metric(t('모터 고장 추력비','Thrust / weight, one motor out'),'oei_ratio',2)]:
    [metric(t('양항비','L/D'),'ld',2),metric(t('정적 여유','Static margin'),'margin',3),metric(t('실속 속도','Stall speed'),'vs',2,' m/s'),
      metric(t('받음각','Angle of attack'),'alpha',2,'°'),metric(t('승강타','Elevator'),'elevator',2,'°'),
      metric(t('종 모드 최대 실수부','Longitudinal max Re'),'lon',4,' /s'),metric(t('횡 모드 최대 실수부','Lateral max Re'),'lat',4,' /s'),
      [t('DESAIN 조건','DESAIN criteria'),...(proposes?['']:[]),b.feasible?t('충족','Met'):esc(b.unmet.join(', '))]];
  const labels=inputs(t),changed=Object.keys(d).filter(k=>typeof d[k]==='number'&&Math.abs(d[k]-q.design[k])>.0000001);
  const alarm=text=>`<div class="fl-warnings"><p>${icon('info',15)}${text}</p></div>`;
  return heading(title,ico('dismiss',t('닫기','Close'),'close'))+
    (isStudy(v.review)?designSheets(v):'')+
    (canApply(v.review)?'':alarm(t('조건을 모두 충족한 설계 없음','No design meets every criterion')))+
    (kind!=='suggest'&&(b.lat>0||b.lon>0)?alarm(t('양의 고유값, 발산 가능성','Positive real part, possible divergence')):'')+
    compared(head,rows)+
    (kind==='optimize'?graph(t('후보별 점수','Candidate score'),[q.history.map(e=>e.score)],{focus:q.history.findIndex(e=>e.step===b.step),ends:['0',String(q.history.at(-1).step)]}):'')+
    (changed.length?compared([t('변경 항목','Changed'),t('현재','Now'),t('추천','Proposed')],
      changed.map(k=>[labels[k]?.[0]??k,designValue(labels,k,d[k]),designValue(labels,k,q.design[k])])):
      proposes?line(t('변경 항목','Changed'),t('없음','None')):'');
}
export function inspection(v){
  if(v.review)return review(v);
  if(v.designRoom)return geometry(v);
  return ({models:picker,tunnel,thrust:thrustPanel,flight})[v.tab](v);
}

