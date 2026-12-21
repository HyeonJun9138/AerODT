import {num,stats,line,hint,choices,graph,stages} from './instruments.js';

export async function readProgress(response,onProgress){
  // A transport chunk can end in the middle of a Korean character or an event.
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let tail='';
  try{
    for(;;){
      const {done,value}=await reader.read();
      tail+=decoder.decode(value,{stream:!done});
      const rows=tail.split('\n');
      tail=done?'':rows.pop();
      for(const row of rows){
        if(!row.trim())continue;
        const record=JSON.parse(row);
        if(record.error)throw Error(record.error.detail);
        if(record.result)return record.result;
        onProgress(record);
      }
      if(done)throw Error('Flight Lab · incomplete response');
    }
  }finally{reader.releaseLock();}
}

export function tuningReview(v,report){
  const {t}=v;
  const names=stages(t);
  const views={
    step:[t('좌우 이동','Side step'),t('횡속도','Lateral speed'),'m/s'],
    gust:[t('돌풍','Gust'),t('횡변위','Lateral displacement'),'m'],
    landing:[t('착륙','Landing'),t('상승률','Climb rate'),'m/s'],
    mission:[t('전 구간','Mission'),t('전진 속도','Forward speed'),'m/s']
  };
  const pair=report.comparisons.find(s=>s.case===v.review.scene)??report.comparisons[0];
  const {before:a,after:b,case:k}=pair;
  const [,caption,unit]=views[k];
  // Use actual time on a common axis. Touchdown can occur at different times.
  const end=Math.max(a.plot.at(-1)[0],b.plot.at(-1)[0]);
  const samples=(rows,n)=>{
    let i=0;
    const values=[];
    for(let j=0;j<=180;j++){
      const at=end*j/180;
      if(at>rows.at(-1)[0]+1e-6)break;
      while(i+2<rows.length&&rows[i+1][0]<at)i++;
      const l=rows[i],r=rows[i+1]??l;
      values.push(n===2?l[n]:l[n]+(r[n]-l[n])*(at-l[0])/Math.max(.00001,r[0]-l[0]));
    }
    return values;
  };
  const compare=(title,prop,suffix,precision=2)=>line(title,
    `${num(a[prop],precision)} <em>→</em> ${num(b[prop],precision)} ${suffix}`);
  const ranking=report.candidates.map(r=>`<div data-selected="${r.index===report.selected}">
    <b>${r.index===0?t('현재','Base'):r.index+1}</b>
    <span>${Object.values(r.gains).map(x=>num(x,2)).join(' / ')}</span>
    <span>${r.passed}/${report.search_count??report.comparisons.length}</span>
    <span>${r.eligible&&r.validated!==false?num(r.score,3):t('제외','Out')}</span></div>`).join('');
  const labels=[t('추천','Tuned'),t('현재','Current'),t('지령','Command')];
  const got=samples(b.plot,1),base=samples(a.plot,1),target=samples(b.plot,2);
  return stats([[t('비행 시험','Flights'),report.runs],[t('누적 비행','Simulated'),num(report.simulated_s/60,1),'min'],
       [t('계산 시간','Elapsed'),num(report.elapsed_s),'s']])+
    line(t('종합 비용','Overall cost'),num(report.before,3)+' <em>→</em> '+num(report.after,3))+
    choices('profile',report.comparisons.map(p=>[p.case,views[p.case][0]]),k)+
    graph(caption,[got,base,target],{unit,ends:['0 s',num(end,1)+' s'],x:'t',labels,sampleCount:181})+
    (k==='mission'?hint(b.stages.map(s=>names[s]).join(' → ')):'')+
    (a.passed?'':hint(t('기존 설정은 이 시험에서 실패했습니다.','The baseline failed this flight.')))+
    (k==='mission'&&b.cruise_rms_mps!=null&&a.cruise_rms_mps!=null?
      compare(t('순항 속도 오차 RMS','Cruise speed RMS'),'cruise_rms_mps','m/s',3):'')+
    compare(k==='mission'?t('가감속 포함 오차 RMS','RMS incl. transitions'):t('추종 오차 RMS','Tracking RMS'),'tracking_rms',unit,3)+
    compare(t('고도 오차 RMS','Height RMS'),'height_rms_m','m',3)+
    (k==='gust'?compare(t('최대 횡변위','Peak drift'),'cross_m','m',3):'')+
    (b.pad_m!=null?compare(t('접지 속도','Touchdown'),'impact_mps','m/s',3):'')+
    compare(t('최대 기울기','Peak attitude'),'peak_deg','°')+
    (k==='step'?compare(t('롤 각속도 RMS','RMS roll rate'),'bank_rate_rms_dps','°/s',2):'')+
    compare(t('사용 전력량','Energy'),'energy_wh','Wh',1)+
    `<details class="fl-rank"><summary>${t('후보별 비교','Candidate scores')} · ${report.evaluations}</summary>
      <div><b>#</b><span>${t('응답 / 감쇠 / 속도','Response / damping / speed')}</span><span>${t('통과','Pass')}</span><span>${t('비용','Cost')}</span></div>
      ${ranking}</details>`+
    hint(t('비용이 낮을수록 좋습니다. 장면별 평균 75%와 최악 조건 25%로 비교합니다. 시험 실패나 큰 성능 저하가 있으면 제외합니다.',
      'Lower is better. The score blends 75% mean cost with 25% worst case. Failed flights or large regressions disqualify a candidate.'));
}
