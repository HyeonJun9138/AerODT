import {endpoint,fold,escapeText as esc,num,smart,icon,btn,ico,choices,stats,line,hint,check,field,graph,
  layoutNames,inputs,warnings,stages,designValue} from './instruments.js';

import {articleSelector,specimenPanel} from './test_article.js';
import {windControls} from './wind_controls.js';
import {weatherInputs,flightReadings,flightMoment} from './flight_wind.js';
import {tunnelMode,thrustPanel} from './thrust_test.js';
import {tiltSwitch,poweredControls} from './powered_controls.js';
import {visualization} from './pressure_display.js';
import {designSheets,hasProposal,isStudy,canApply} from './design_comparison.js';
import {queueCard,validationTable} from './controller_review.js';
import {tuningReview} from './tuning_review.js';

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
const gainRows=(v,g)=>`<div class="fl-matrix"><div><b>${v.t('축','Axis')}</b><span>Kp</span><span>Kd</span></div>
  ${['Roll','Pitch','Yaw'].map((axis,i)=>`<div><b>${axis}</b><span>${smart(g.kp[i],2)}</span><span>${smart(g.kd[i],2)}</span></div>`).join('')}</div>`;

export function picker(v){
  const {t,d,preset,book,scope}=v;
  const all=book.presets.filter(p=>scope==='all'||(scope==='people')===!!p.design.seats);
  const card=p=>`<button type="button" class="fl-preset" data-do="preset:${p.id}" aria-pressed="${p.id===preset}">
    <img src="${endpoint}presets/${p.id}.png" alt="" decoding="async" loading="lazy">
    <span class="fl-preset-label">${esc(p.design.name)}</span>
    <small>${esc(p[v.lang])}</small>${preset===p.id?icon('check',14):''}
  </button>`;
  const parent=book.presets.find(p=>p.id===preset);
  const stock=all.filter(p=>p.design.shell).sort((a,b)=>Number(b.id.startsWith('kp2'))-Number(a.id.startsWith('kp2')));
  const study=all.filter(p=>!p.design.shell);
  const grid=entries=>'<div class="fl-presets">'+entries.map(card).join('')+'</div>';
  const saved=book.designs.find(m=>m.id===v.saved?.id);
  return (saved?savedItem(v,saved):'')+
    btn('designer',t('비행체 설계에서 편집','Edit in Aircraft Design'),'sliders','fl-wide')+
    heading(t('기체 선택','Aircraft'),`<span class="fl-mini">${all.length}${t('개 형상',' templates')}</span>`)+
    choices('filter',[['all',t('전체','All')],['people',t('유인기','Passenger')],['uncrewed',t('무인기','Drone')]],scope)+
    (stock.length?block('AeroDT',grid(stock)):'')+
    (study.length?block(t('추천 배치','Concept layouts'),grid(study)):'')+
    (parent?.design.shell?hint(t('기존 3D 기체를 설계 치수에 맞춰 표시합니다. 시험 성능은 전기 기체용 6자유도 개념 모델로 계산합니다.',
      'Library geometry is sized to this design. Flight tests use the electric 6-DOF concept model.')):parent?hint(t(`배치 참고 · ${esc(parent.reference)} 계열. 치수와 성능은 시험용 설계값입니다.`,
      `Layout study · ${esc(parent.reference)} family. Dimensions and performance are illustrative.`)):'')+
    line(t('구동 방식','Architecture'),airframes(v)[d.airframe])+alertBox(v);
}

function savedItem(v,m){
  const {t}=v;
  const active=m.id===v.saved?.id;
  return `<article class="fl-saved" data-current="${active}">
    <button type="button" data-do="load:${m.id}" class="fl-saved-main">
      <img src="${m.preview_url}" alt="" loading="lazy">
      <span><b>${esc(m.name)}</b><small>${airframes(v)[m.design.airframe]}</small>
      <small>R${m.revision} · ${tstamp(m.saved,v.lang)}</small></span>
    </button>
    <div>${ico('copy:'+m.id,t('복제','Duplicate'),'branch')}${ico('archive:'+m.id,t('보관함에서 빼기','Archive'),'trash')}</div>
  </article>`;
}
function shelf(v){
  const {t}=v;
  return heading(t('저장한 기체','Saved aircraft'),`<span class="fl-mini">${v.book.designs.length} / 100</span>`)+
    (v.book.designs.length?v.book.designs.map(m=>savedItem(v,m)).join(''):
    hint(t('이름과 도장을 정한 뒤 저장하면 이곳에 표시됩니다.','Save a design to see it here.')))+
    hint(t('같은 설계를 다시 저장하면 새 버전으로 기록됩니다. 다른 기체로 남기려면 사본을 만드세요.',
           'Saving creates a revision. Duplicate a design to keep both in the list.'));
}

const finishes=[
  ['#e8f1f5','#12659f'],['#e4e2dc','#e66828'],['#263d51','#46d3d7'],
  ['#b4c4b5','#254b3c'],['#eee8e0','#a72b43'],['#282c32','#cfb376']];
function livery(v){
  const {d,t}=v;
  return `<label class="fl-text">${t('기체명 · 동체 표기','Name · fuselage marking')}
    <input data-key="name" maxlength="32" type="text" value="${esc(d.name)}"></label>
    <div class="fl-finishes">${finishes.map(([s,a],i)=>`<button style="--a:${a};--s:${s}" type="button" data-do="paint:${s},${a}"
      aria-label="${t('도장','Finish')} ${i+1}" aria-pressed="${s===d.skin&&a===d.accent}"></button>`).join('')}</div>
    <div class="fl-colors">${['skin','accent'].map((k,i)=>`<label><input type="color" data-key="${k}" value="${d[k]}">
    ${i?t('포인트','Accent'):t('동체','Body')} <small>${d[k].toUpperCase()}</small></label>`).join('')}</div>`;
}
function shells(v){
  const {d,t}=v;
  const entries=v.book.presets.filter(p=>p.design.shell&&p.design.airframe===d.airframe&&p.design.seats===d.seats);
  return entries.length?'<div class="fl-shells">'+choices('shell',[
    ['custom',t('맞춤형','Custom')],...entries.map(p=>[p.design.shell,esc(p.design.name)])],d.shell??'custom')+'</div>':'';
}
function component(v,key){
  const {book,d,t}=v;
  const choices=book.visual_parts?.[key];
  const body=key==='body_style';
  if(!choices?.length||(body&&(!d.seats||d.shell)))return '';
  const names=body?{
    kp2a:t('KP-2A · 바퀴','KP-2A · Wheels'),kp2a_skid:t('KP-2A · 스키드','KP-2A · Skids'),
    urban:t('NASA 쿼드 · 스키드','NASA Quad · Skids'),cruise:t('NASA 순항형 · 바퀴','NASA L+C · Wheels'),
    tilt:t('NASA 틸트 · 바퀴','NASA Tilt · Wheels')
  }:{
    kp2a:t('KP-2A · 5엽','KP-2A · 5 blades'),kp2c:t('KP-2C · 2엽','KP-2C · 2 blades'),
    urban:t('NASA 쿼드 · 4엽','NASA Quad · 4 blades'),tilt:t('NASA 틸트 · 8엽','NASA Tilt · 8 blades')
  };
  const label=body?t('동체 · 착륙장치','Body and gear'):t('프로펠러 형상','Propeller shape');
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
    detail=`<label class="fl-text">${t('추진 배치','Configuration')}<select data-choice="layout">${configs}</select></label>`+
      shells(v)+component(v,'body_style')+fields(v,['seats','mtow_kg','length_m','width_m','cg_pct',...(!g.wing?['span_m']:[])])+
      hint(t('무게중심과 주익 위치는 기수부터 동체 길이의 비율로 잽니다. 탑승자 1명당 84 kg을 배정합니다.',
        'CG and wing station are measured from the nose. Each occupied seat budgets 84 kg.'))+
      block(t('질량 배분','Mass budget'),budget(v))+
      block(t('관성 모멘트 · kg·m²','Moments of inertia · kg·m²'),stats(g.inertia.map((value,i)=>[['Ixx','Iyy','Izz'][i],smart(value)])));
  }else if(v.part==='wing'){
    detail=fields(v,['span_m','area_m2','wing_pct','wing_height','sweep_deg','incidence_deg','dihedral_deg','tail_ratio','fin_ratio'])+
      stats([[t('가로세로비','Aspect ratio'),num(r.coefficients.ar,2)],[t('평균 시위','Mean chord'),smart(g.chord_m),'m'],
        [t('정적 여유','Static margin'),num(r.coefficients.sm*100),'%']])+
      hint(t('미익 면적비는 주익 면적 기준입니다. 해석에서 AVL을 실행할 수 있습니다.','Tail ratios use the main wing area. Use Analysis for an AVL cruise evaluation.'));
  }else if(v.part==='power'){
    detail=line(t('전기 모터','Electric motors'),g.motors.length+t('개',' drives'))+
      component(v,'blade_set')+
      fields(v,['diameter_m','motor_kw','battery_kwh','cruise_mps',...(g.tilt_count?['tilt_rate']:[])])+
      stats([[t('총 출력','Peak power'),smart(g.motors.length*d.motor_kw),'kW'],[t('호버 출력','Hover'),smart(r.hover_kw),'kW'],
        [t('회전면 간격','Blade gap'),smart(r.gap_m),'m']])+
      (v.book.visual_parts?hint(t('형상 선택은 3D 모델에 적용됩니다. 추력 계산에는 설계 직경과 모터 출력을 사용합니다.',
        'Shape changes the 3D model. Thrust uses the design diameter and motor power.')):'')+
      hint(t('직경과 출력은 모터 전체에 동일하게 적용됩니다. 체공 시간은 배터리 15%를 남기는 조건입니다.',
        'All motors use the same disk size and power. Endurance leaves a 15% reserve.'));
  }else detail=livery(v);
  const tabs=[['body',t('동체','Body')],...(g.wing?[['wing',t('날개','Wing')]]:[]),['power',t('추진','Power')],['paint',t('도장','Paint')]];
  const goal=choices('goal',[['range',t('항속 거리','Range')],['hover',t('체공 시간','Endurance')],['reserve',t('추력 여유','Thrust')]],o.goal);
  if(v.part==='study')return heading(t('공력 분석','Analysis'))+(g.wing?(v.book.desain?
      btn('run:avl',t('AVL 순항 해석','AVL cruise analysis'),'chart','fl-wide')+
      btn('run:optimize',t('AI 최적화','AI optimize')+' · 0.2.0','lab','fl-accent fl-wide')+
      hint(t('DESAIN이 주익과 미익을 바꿔 가며 후보를 만듭니다. 편집 가능한 치수로 변환한 뒤 AVL을 다시 실행합니다.',
        'DESAIN generates wing and tail proposals. AVL validates the editable geometry.')):
      hint(t('서버에 AVL과 DESAIN이 설치되어야 합니다.','AVL and DESAIN are required on this server.'))):
      hint(t('AVL과 AI 최적화는 주익이 있는 기체에 적용됩니다.','AVL and AI optimization require wings.')))+
      block(t('조합 비교','Trade study'),goal+btn('run:suggest',t('설계 추천','Compare candidates'),'compare','fl-wide'))+
      block(t('시험 환경','Atmosphere'),packs(v));
  return heading(tabs.find(p=>p[0]===v.part)?.[1]??'')+detail+alertBox(v);
}
function budget(v){
  const {stats:r,t,d}=v;
  const names=[t('배터리','Battery'),t('탑승자','People'),t('모터','Motors'),t('구조','Structure')];
  return `<div class="fl-budget">${r.mass_budget.map((m,i)=>`<span style="--width:${100*m/d.mtow_kg}%;--slot:${i}"></span>`).join('')}</div>`+
    r.mass_budget.map((m,i)=>line(names[i],smart(m)+' kg')).join('')+
    line(t('남은 질량','Remaining'),smart(r.headroom_kg)+' kg');
}
function control(v){
  const {t,stats:r}=v;
  return heading(t('제어기 튜닝','Controller'))+
    '<div class="fl-server">'+queueCard(v)+'</div>'+
    fold('matrix',t('정밀 튜닝 조건','Study conditions'),hint(t('30개 이득 조합으로 기체당 10조건을 시험합니다. 기존 설정과 상위 3개를 다른 5조건에서 다시 시험합니다. 좌우 이동, 고온·고지대, 돌풍, 조종, 순항과 착륙을 포함합니다. 모터 고장은 별도입니다.',
      '30 gain sets × 10 scenarios. The baseline and three contenders fly 5 additional cases. Includes pilot input, gusts, hot and high, cruise and landing. Motor failures are separate.')))+
    fold('manual',t('직접 조정 및 빠른 비교','Manual gains and quick comparison'),fields(v,['response','damping','velocity_gain'])+
    hint(t('자세 응답이 빠를수록 명령을 빠르게 추종하지만 모터 지연이 크면 진동할 수 있습니다.',
      'Faster response can amplify oscillations when motors lag.'))+
    block(t('자세 제어 이득','Attitude gains'),gainRows(v,r.gains)+
      line(t('모터 시정수','Motor lag'),num(r.gains.lag_s*1000,0)+' ms')+
      line(t('목표 고유 진동수','Target frequency'),num(r.gains.omega,2)+' rad/s'))+
    btn('run:tune',t('빠른 비교 · 32회','Quick check · 32 flights'),'sliders','fl-wide fl-accent')+
    (v.book.tuning_cases?hint(t('현재 설정과 이득 후보로 좌우 이동, 돌풍, 착륙, 전체 임무를 시험합니다. 앞선 결과로 후보를 좁힙니다. 8개 조합, 총 32회입니다.',
      'Eight gain sets fly a lateral step, gust, landing and full mission each. Earlier results guide the final candidates. 32 flights in total.')):
    hint(t('고도 8 m에서 횡속도 0 → 2.4 → 0 m/s를 지시하고 속도·고도 오차와 기울기, 초과 응답을 비교합니다.',
      'A 0 → 2.4 → 0 m/s side step at 8 m scores tracking and height errors, bank and overshoot.')))+
    block(t('시험 환경','Test atmosphere'),(v.book.tuning_cases?fields(v,['height','wind']):'')+packs(v)))+alertBox(v);
}
function tunnel(v){
  const {t,stats:r,book,options:o}=v,p=r.tunnel;
  const analysis=r.geometry.wing?
    block(t('순항 해석','Cruise analysis'),
      (book.desain?btn('run:avl',t('AVL 해석','Run AVL'),'chart','fl-wide'):'')+
      hint(book.desain?t('설계 순항 속도에서 주익과 미익의 안정성 및 트림을 확인합니다. AI 최적화는 비행체 설계에서 실행합니다.',
        'Check stability and trim at design cruise. AI optimization is in Design.'):
        t('이 서버에 DESAIN과 AVL이 설치되지 않았습니다. 아래 추정치는 공력 계수 모델을 사용합니다.',
          'DESAIN and AVL are not configured on this server. Estimates use the aerodynamic model.'))):
    hint(t('주익이 없는 기체는 로터 유도속도와 항력을 표시합니다.','Rotor inflow and drag are displayed for this wingless design.'));
  if(v.piece)return tunnelMode(v)+specimenPanel(v);
  const coefficients=r.geometry.wing&&p.speed>0?
    line(t('양력계수 CL','Lift coefficient CL'),num(p.cl,3))+
    line(t('항력계수 CD','Drag coefficient CD'),num(p.cd,4))+
    line(t('양항비 L/D','Lift to drag'),p.cd>0?num(p.cl/p.cd,2):'–'):'';
  const pressure=v.pressure&&v.stage?
    fold('cp',t('표면 압력 분포 · Cp','Surface pressure · Cp'),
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
    fold('polar',r.geometry.wing?t('양력과 항력 · CL / CD','Lift and drag · CL / CD'):t('항력과 동압','Drag and dynamic pressure'),
      hint(t('정면 송풍 · 모터 정지 기준입니다.','Axial flow with motors off.'))+
      coefficients+line(t('동압','Dynamic pressure'),smart(p.dynamic_pa)+' Pa')+
      (r.geometry.wing?line(t('주익 양력','Lift'),smart(p.lift_n)+' N'):'')+
      line(t('항력','Drag'),smart(p.drag_n)+' N')+
      (r.geometry.wing?
      graph(t('받음각에 따른 양력계수','Lift coefficient'),[p.polar.map(k=>k.cl)],{focus:o.alpha+12,ends:['−12°','22°'],x:'α'})+
      graph(t('날개 하중 분포','Span loading'),[p.spanload.map(k=>k.newton_m)],{unit:'N/m',ends:['L','R'],x:t('타원 근사','Elliptical')}):'')+
      analysis)+
    (r.geometry.wing?fold('wing',t('주익 조정','Wing adjustment'),fields(v,['wing_pct','wing_height','incidence_deg','dihedral_deg','sweep_deg'])):'')+
    fold('ambient',t('대기 조건과 계산 기준','Atmosphere and method'),packs(v)+line(t('공기 밀도','Air density'),num(r.rho,3)+' kg/m³')+line(t('호버 유도속도','Hover inflow'),smart(p.induced_mps)+' m/s')+
    hint(t('단면 패널법으로 압력을 계산하고 날개 순환과 로터 유도속도로 3D 후류를 근사합니다. 시간에 따른 와류 해석은 한 단면에 한정합니다. 비행 하중은 별도 모델로 계산합니다.',
      'Section panels estimate pressure. Wing circulation and rotor inflow approximate the 3D wake. Time-resolved shedding is solved on one slice. Flight loads use a separate model.')))+alertBox(v);
}

function flight(v){
  const {t,stats:r,book,options:o,trial}=v,names=stages(t);
  const weather=book.directional_wind,combined=!!trial?.frames[0]?.wind_ned_mps;
  const skip=r.geometry.tilt_count?[]:['transition','reverse'];
  const sequence=['takeoff',r.geometry.tilt_count?'transition':'accelerate','cruise',r.geometry.tilt_count?'reverse':'decelerate','landing'];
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
      <small>${trial.recorded?t('시험 기록 저장됨','Test recorded'):t('임시 설계','Draft')} · ${num(s.duration_s)} s</small></section>`+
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
      fold('rpm',combined?t('모터별 회전수 · 추력','Motor RPM · thrust'):t('실시간 모터 회전수','Motor RPM'),`<div class="fl-rpm">${r.geometry.motors.map((_,i)=>
        `<span>M${i+1}<b data-motor="${i}">–</b>${combined?'<small data-load="'+i+'"></small>':''}</span>`).join('')}</div>`)+
      hint(t('고도는 유지 구간에서, 순항 속도는 마지막 3초의 전방 평균으로 평가합니다. 횡변위 한도는 5 m, 접지 오차 한도는 1 m입니다. 횡이동 시험은 횡변위 판정에서 제외합니다.',
        'Uses held altitude and the final 3 s of forward cruise. Lateral limit 5 m except in side-step tests. Pad tolerance 1 m.')));
  }
  const failure=o.case==='oei'?`<label class="fl-text">${t('고장 모터','Disabled drive')}<select data-choice="motor">
    ${r.geometry.motors.map((m,i)=>`<option value="${i+1}" ${selected(i+1,o.motor)}>M${i+1} · ${m.pusher?t('푸셔','Pusher'):
      (m.x>0?t('전방','Front'):t('후방','Rear'))+' '+(m.y>0?t('우측','right'):t('좌측','left'))}</option>`).join('')}</select></label>`+
      hint(r.geometry.motors[o.motor-1]?.pusher?
        t('순항 속도에 도달한 뒤 푸셔를 정지합니다. 고장 후 남은 모터로 속도와 자세를 유지하는지 확인합니다.',
          'The pusher stops in cruise. Check speed and attitude with the remaining drives.'):
        t('이륙 후 제자리 비행 중에 지정한 모터를 정지합니다. 남은 모터로 자세를 회복하는지 확인합니다.',
          'The selected motor stops in hover after takeoff. Check recovery on the remaining drives.')):'';
  return heading(weather?t('비행 + 바람','Flight + wind'):t('비행 시험','Flight tests'),`<span class="fl-mini">6-DOF · 50 Hz</span>`)+
    (trial?'<details class="fl-fold" data-fold="cases"><summary>'+t('시험 조건','Conditions')+' · '+names[o.case]+'</summary>':'')+
    `<div class="fl-cases">${book.cases.filter(k=>!skip.includes(k)).map(k=>btn('case:'+k,names[k],'','',`aria-pressed="${k===o.case}"`)).join('')}</div>`+
    (o.case==='mission'?hint(sequence.map(k=>names[k]).join(' → ')):'')+
    failure+(weather?weatherInputs(v):o.case==='gust'?hint(t('이륙 후 4.5초 동안 측풍을 7 m/s 높입니다.','Adds 7 m/s of crosswind for 4.5 s.')):'')+
    (trial?'</details>':'')+
    btn('run:trial',trial?t('다시 시험','Repeat test'):t('시험 시작','Start test'),'play','fl-wide fl-accent')+
    result+(combined?flightReadings(v):'')+
    fold('flight-atmosphere',weather?t('대기 조건','Atmosphere'):t('시험 조건','Flight conditions'),(weather?'':fields(v,['height','wind']))+packs(v))+
    (trial?'':btn('tab:thrust',t('풍동에서 추력 시험','Open thrust test'),'forecast','fl-wide'))+
    (trial?'':hint(t('저장한 설계로 실행하면 최근 20회 결과를 보관합니다. 시험 판정은 개념 모델의 응답 기준입니다.',
      'Saved revisions retain 20 results. Limits apply to the concept model.')))+
    alertBox(v)+(v.history?.length?block(t('최근 시험','Test history'),v.history.slice(0,6).map(a=>
      line(names[a.case]+' · '+tstamp(a.saved,v.lang),(a.result.passed?'✓ ':'× ')+num(a.result.duration_s)+' s')).join('')):'');
}

export function review(v){
  const {t,review:{kind,data:q,archived}}=v;
  const d=archived?q.candidates[0].gains:v.d;
  const note=archived?hint(t('이전 버전의 기록입니다. 현재 기체에 적용할 수 없습니다.',
    'Read-only history. These gains belong to an earlier aircraft revision.')):'';
  const name={tune:t('자동 튜닝','Auto-tune'),suggest:t('설계 추천','Design study'),avl:'AVL',optimize:'DESAIN PPO · AVL'}[kind];
  const compare=(label,a,b)=>line(label,`${a} <em>→</em> ${b}`);
  let content='';
  if(kind==='tune'&&q.checks&&q.selected===null)return heading(t('정밀 튜닝 결과','Controller study'),ico('dismiss',t('닫기','Close'),'close'))+
    note+hint(t('모든 검증 조건을 만족한 후보가 없습니다. 기존 제어기를 유지합니다. 아래는 기존 설정의 판정입니다.',
      'No candidate passed every guard. The controller stays unchanged. Baseline checks follow.'))+validationTable(v,q);
  if(kind==='tune'&&q.comparisons){
    content=validationTable(v,q)+tuningReview(v,q)+gainRows(v,q.gains);
  }else if(kind==='tune'){
    const expected=q.trace.map(r=>r[2]),before=q.trace.map((_,i)=>q.baseline[i]?.[1]??0);
    content=compare(t('응답 비용','Tracking cost'),num(q.before,3),num(q.after,3))+
      graph(t('횡속도','Side-step response'),[q.trace.map(r=>r[1]),before,expected],
        {unit:'m/s',ends:['0 s','8.2 s'],x:'t',labels:[t('추천','Tuned'),t('현재','Current'),t('지령','Command')]})+
      gainRows(v,q.gains)+hint(t('비용이 낮을수록 응답이 좋습니다. 선택한 이득을 적용한 뒤 전체 임무에서도 확인하세요.',
        'Lower cost is better. Verify the proposed gains in a full mission.'));
  }else if(kind==='suggest'){
    const a=q.before,b=q.after;
    content=compare(t('항속 거리','Range'),smart(a.range_km),smart(b.range_km)+' km')+
      compare(t('호버','Hover'),smart(a.hover_min),smart(b.hover_min)+' min')+
      compare(t('OEI 추력비','OEI thrust / weight'),num(a.oei_ratio,2),num(b.oei_ratio,2));
  }else{
    const a=q.before,b=q.after;
    const metric=(label,k,n,unit='')=>kind==='avl'?line(label,tableData(a[k],n,unit)):
      compare(label,tableData(a[k],n),tableData(b[k],n,unit));
    content=metric(t('양항비','L/D'),'ld',2)+metric(t('정적 여유','Static margin'),'margin',3)+
      metric(t('실속 속도','Stall speed'),'vs',2,' m/s')+metric(t('받음각','Angle of attack'),'alpha',2,'°')+
      metric(t('승강타','Elevator'),'elevator',2,'°')+metric(t('종 모드 최대 실수부','Longitudinal max Re'),'lon',4,' /s')+
      metric(t('횡 모드 최대 실수부','Lateral max Re'),'lat',4,' /s')+
      ((b.lat>0||b.lon>0)?`<div class="fl-warnings">${t('양의 고유값이 남았습니다. 발산 가능성이 있어 추가 검증이 필요합니다.',
         'Positive real part. Check potential divergence before interpreting this result.')}</div>`:'')+
      line(t('DESAIN 조건','DESAIN criteria'),b.feasible?t('충족','Met'):esc(b.unmet.join(' · ')))+
      (d.shell?hint(t('연결익과 꼬리날개는 등가 주익·미익으로 단순화했습니다.',
        'Joined wings and tail surfaces use equivalent lifting surfaces.')):'')+
      hint(t('주익·미익의 선형 와류격자 해석입니다. 프롭워시와 실속 이후의 비선형 거동은 포함하지 않습니다.',
        'Linear vortex-lattice wing and tail model. Excludes propwash and post-stall behavior.'))+
      (kind==='optimize'?graph(t('후보별 점수','Candidate score'),[q.history.map(e=>e.score)],{focus:q.history.findIndex(e=>e.step===b.step),ends:['0',String(q.history.at(-1).step)]}):'');
  }
  const changed=Object.keys(d).filter(k=>typeof d[k]==='number'&&Math.abs(d[k]-q.design[k])>.0000001);
  const labels=inputs(t);
  const title=archived?esc(q.design.name)+' · '+t('제어 기록','Control history'):name;
  return heading(title,ico('dismiss',t('닫기','Close'),'close'))+note+
    (isStudy(v.review)?designSheets(v)+hint(t('해석용 평면도 · 같은 축척','Equivalent planforms · same scale')):'')+
    (!canApply(v.review)?`<div class="fl-warnings">${t('조건을 모두 충족한 설계가 없어 비교만 가능합니다.','No candidate meets all constraints. Comparison only.')}</div>`:'')+
    (kind==='optimize'&&q.verified?hint(t(`생성 ${q.evaluations}건 · 설계값으로 AVL 확인 ${q.verified}건`,
     `${q.evaluations} candidates · ${q.verified} verified in AVL with editable dimensions`)):q.comparisons?'':hint(t(`${q.evaluations}개 조건을 계산했습니다.`,`${q.evaluations} evaluations.`)))+content+
    (changed.length?block(t('변경 항목','Proposed changes'),changed.map(k=>compare(labels[k]?.[0]??k,designValue(labels,k,d[k]),designValue(labels,k,q.design[k]))).join('')):
     kind==='avl'?'':hint(t('현재 설계보다 좋은 후보를 찾지 못했습니다.','The current design scored best.')))+
    (isStudy(v.review)&&canApply(v.review)&&hasProposal(v)?hint(t('적용하면 현재 편집본이 바뀝니다. 실행 취소로 되돌릴 수 있습니다.',
      'Apply to update the working design. Undo restores it.')):'');
}
export function connect(v){
  const {t,saved:m}=v;
  if(!m)return '';
  return heading(t('다른 화면에서 열기','Open in'),ico('dismiss',t('닫기','Close'),'close'))+
    `<div class="fl-open-hero"><img src="${m.preview_url}" alt=""><h3>${esc(m.name)}</h3><small>R${m.revision} · ${airframes(v)[m.design.airframe]}</small></div>`+
    [['drone','yoke',t('조종 연습','Pilot Training'),t('직접 조종 · 비행장과 임무 선택','Manual flight · Select a field')],
     ['aam','plane','AAM',t('단일 비행 · 버티포트 간 자동 운항','Single flight · Fly between vertiports')],
     ['cinema','camera',t('시네마','Cinema'),t('기체 둘러보기와 촬영','Inspect and film the model')]]
      .map(([k,i,label,desc])=>btn('go:'+k,`<span><b>${label}</b><small>${desc}</small></span>${icon('forward')}`,
        i,'fl-destination',disabled(!m.ready&&k!=='cinema'))).join('')+
    (!m.ready?alertBox(v):'')+hint(t('저장한 형상과 도장으로 엽니다. 비행 시뮬레이션은 출발 전에 직접 시작하세요.',
       'Opens your saved aircraft and livery. Start the flight after checking the route.'));
}
export function inspection(v){
  if(v.review)return review(v);
  if(v.designRoom)return geometry(v);
  return ({models:picker,control,tunnel,thrust:thrustPanel,flight,shelf,connect})[v.tab](v);
}

