// The panel of the tunnel: 조건 (what is set for the test in hand) and 결과 (what came of it), the same two for the three
// kinds of test. Starting and stopping is in the strip (test_strip.js), what is drawn in the bar (test_bar.js).
import {escapeText as esc,num,smart,icon,btn,check,choices,stats,line,field,fold,graph,stages,warnings} from './instruments.js';
import {specimenConditions,specimenResults} from './test_article.js';
import {windControls} from './wind_controls.js';
import {weatherInputs,flightReadings,flightMoment} from './flight_wind.js';
import {thrustConditions,thrustResults} from './thrust_test.js';
import {poweredControls,motorResults} from './powered_controls.js';
import {gridOptions,methodRows} from './volume_display.js';

const part=(title,body,note='')=>`<section class="fl-part"><h3>${title}${note?`<span>${note}</span>`:''}</h3>${body}</section>`;
const fields=(v,keys)=>keys.map(key=>field(v,key)).join('');
const tstamp=(saved,lang)=>new Date(saved).toLocaleString(lang,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
const air=v=>fold('ambient',v.t('대기','Atmosphere'),fields(v,['elevation','temp']));
export function alertBox(v){
  const {t,stats:r}=v,words=warnings(t);
  return r.warnings.length?`<div class="fl-warnings">${r.warnings.map(k=>`<p>${icon('info',15)}${words[k]??k}</p>`).join('')}</div>`:'';
}

function tunnelConditions(v){
  const {t,stats:r}=v;
  if(v.piece)return specimenConditions(v);
  return part(t('바람','Wind'),field(v,'speed')+windControls(v))+
    part(t('자세','Attitude'),field(v,'alpha')+(r.geometry.tilt_count?field(v,'tilt'):''))+
    part(t('모터','Motors'),(v.stage?check(t('모터 구동','Motors running'),v.spin,'motors'):'')+(v.spin?poweredControls(v):''))+
    `<div class="fl-folds">${air(v)}${v.stage?fold('grid',t('고급','Advanced'),gridOptions(t,v.stage.volume)):''}</div>`+alertBox(v);
}

function tunnelResults(v){
  const {t,stats:r,options:o}=v,p=r.tunnel;
  if(v.piece)return specimenResults(v);
  const wing=r.geometry.wing;
  const loads=(wing&&p.speed>0?line(t('양력계수 CL','Lift coefficient CL'),num(p.cl,3))+line(t('항력계수 CD','Drag coefficient CD'),num(p.cd,4))+
      line(t('양항비 L/D','Lift to drag'),p.cd>0?num(p.cl/p.cd,2):'–'):'')+
    line(t('동압','Dynamic pressure'),smart(p.dynamic_pa)+' Pa')+(wing?line(t('주익 양력','Wing lift'),smart(p.lift_n)+' N'):'')+line(t('항력','Drag'),smart(p.drag_n)+' N')+
    (wing?graph(t('받음각에 따른 양력계수','Lift coefficient over angle of attack'),[p.polar.map(k=>k.cl)],{focus:o.alpha+12,ends:['−12°','22°'],x:'α'})+
      graph(t('날개 하중 분포','Span loading'),[p.spanload.map(k=>k.newton_m)],{unit:'N/m',ends:[t('좌','L'),t('우','R')],x:t('타원 근사','Elliptical')}):'');
  return (v.spin?motorResults(v):'')+
    part(wing?t('양력과 항력','Lift and drag'):t('항력','Drag'),loads,t('정면 송풍, 모터 정지','Axial flow, motors off'))+
    (v.pressure&&v.stage?part(t('표면 압력 분포','Surface pressure'),'<div class="fl-pressure-actions"></div><div class="fl-section-output"></div>','Cp'):'')+
    `<div class="fl-wake-label"></div><div class="fl-folds">${fold('method',t('계산 방식','Method'),
      line(t('공기 밀도','Air density'),num(r.rho,3)+' kg/m³')+line(t('호버 유도속도','Hover inflow'),smart(p.induced_mps)+' m/s')+
      line(t('표면 압력','Surface pressure'),t('단면 패널법','Section panels'))+line(t('후류','Wake'),t('날개 순환, 로터 유도속도','Wing circulation, rotor inflow'))+
      (v.stage?.volume?.enabled?methodRows(t):''))}</div>`;
}

function flightConditions(v){
  const {t,stats:r,book,options:o}=v,names=stages(t),skip=r.geometry.tilt_count?[]:['transition','reverse'];
  const failure=o.case==='oei'?`<label class="fl-text fl-drive">${t('고장 모터','Failed motor')}<select data-choice="motor">
    ${r.geometry.motors.map((m,i)=>`<option value="${i+1}" ${i+1===o.motor?'selected':''}>M${i+1}, ${m.pusher?t('푸셔','Pusher'):
      (m.x>0?t('전방','Front'):t('후방','Rear'))+' '+(m.y>0?t('우측','right'):t('좌측','left'))}</option>`).join('')}</select></label>`:'';
  return part(t('시험 종류','Test'),`<div class="fl-cases">${book.cases.filter(k=>!skip.includes(k)).map(k=>
      btn('case:'+k,names[k],'','',`aria-pressed="${k===o.case}"`)).join('')}</div>`+failure+field(v,'height'))+
    part(t('바람','Wind'),weatherInputs(v))+`<div class="fl-folds">${air(v)}</div>`+alertBox(v);
}

const reasons=t=>({attitude:t('자세 한계 초과','Attitude limit'),battery:t('배터리 소진','Battery empty'),lift:t('이륙 실패','Takeoff failed'),
  impact:t('높은 접지 속도','Hard touchdown'),height:t('고도 오차','Altitude error'),speed:t('순항 속도 이탈','Cruise speed error'),
  position:t('경로 이탈','Position error'),settling:t('접지 미완료','No touchdown'),control:t('방향 유지 실패','Heading deviation'),touch:t('예상 밖 접지','Unexpected touchdown')});
function flightResults(v){
  const {t,stats:r,trial}=v,names=stages(t),{result:s,frames}=trial;
  const chartNames={altitude_m:t('고도','Height'),speed_mps:t('속도','Speed'),power_kw:t('출력','Power'),roll_deg:t('자세','Attitude')};
  const unit={altitude_m:'m',speed_mps:'m/s',power_kw:'kW',roll_deg:'°'}[v.chart];
  const extra={altitude_m:'target_m',speed_mps:'airspeed_mps',roll_deg:'pitch_deg'}[v.chart];
  const curves=[frames.map(f=>f[v.chart]),...(extra?[frames.map(f=>f[extra])]:[])];
  const labels=!extra?[]:v.chart==='roll_deg'?[t('롤','Roll'),t('피치','Pitch')]:v.chart==='speed_mps'?[t('대지속도','Ground'),t('대기속도','Air')]:[t('측정','Measured'),t('지령','Demand')];
  return `<section class="fl-result" data-outcome="${s.passed?'pass':'fail'}"><b>${s.passed?t('조건 충족','Met thresholds'):reasons(t)[s.reason]??t('한계 초과','Limit exceeded')}</b>
      <small>${names[trial.case]??''}, ${num(s.duration_s)} s</small></section>`+flightMoment(v)+
    part(t('기록','Record'),choices('chart',Object.entries(chartNames),v.chart)+graph(chartNames[v.chart],curves,{unit,playback:true,labels,ends:['0 s',num(s.duration_s)+' s'],x:'t'}))+
    part(t('비행 성능','Performance'),stats([[t('고도 오차 RMS','Height error RMS'),smart(s.rms_m),'m'],[t('최대 경사','Peak angle'),num(s.max_deg),'°'],
      [t('최대 출력','Peak power'),smart(s.max_kw),'kW'],[t('접지 속도','Touchdown'),trial.segments.some(a=>a.stage==='landing')?num(s.impact_mps,2):'–','m/s'],
      [t('소비 전력량','Energy'),smart(s.energy_wh),'Wh'],[t('남은 배터리','Battery left'),num(s.min_soc),'%'],[t('최대 횡변위','Lateral travel'),smart(s.peak_cross_m),'m'],
      ...(s.pad_error_m!=null?[[t('접지 오차','Pad error'),smart(s.pad_error_m),'m']]:[]),
      ...(s.cruise_mps!=null?[[trial.case==='oei'?t('고장 후 속도','After failure'):t('순항 평균','Cruise mean'),num(s.cruise_mps),'m/s']]:[])]))+
    part(t('지금 이 순간','At this moment'),flightReadings(v))+
    `<div class="fl-folds">${fold('rpm',t('모터별 회전수와 추력','Speed and thrust by motor'),`<div class="fl-rpm">${r.geometry.motors.map((_,i)=>
      `<span>M${i+1}<b data-motor="${i}">–</b><small data-load="${i}"></small></span>`).join('')}</div>`)}${
      v.history?.length?fold('history',t('최근 시험','Recent tests'),v.history.slice(0,6).map(a=>
        line(esc(names[a.case])+', '+tstamp(a.saved,v.lang),(a.result.passed?t('통과','Pass'):t('실패','Fail'))+', '+num(a.result.duration_s)+' s')).join('')):''}</div>`;
}

export const hasResults=v=>v.tab!=='flight'||Boolean(v.trial);
export function testPanel(v){
  const results=v.page==='results'&&hasResults(v);
  if(v.tab==='thrust')return results?thrustResults(v):thrustConditions(v)+`<div class="fl-folds">${air(v)}</div>`+alertBox(v);
  if(v.tab==='flight')return results?flightResults(v):flightConditions(v);
  return results?tunnelResults(v):tunnelConditions(v);
}
