import {buildElement as el, buildSvg as svg} from '../../../../../platform/web/dom_builder.js';

export const value = (n, digits=0) => Number.isFinite(n) ? n.toLocaleString('ko-KR',{maximumFractionDigits:digits}) : '—';
export const minutes = n => Number.isFinite(n) ? `${value(n/60,1)}분` : '—';
export const percent = n => Number.isFinite(n) ? `${value(n,1)}%` : '—';
// A text of a day or a schedule kept from before 26 December 2026 joined its parts with a middle dot, with or without spaces.
export const withCommas = text => String(text??'').replace(/\s*\u00b7\s*/g,', ');
export const clock = n => {
  if(!Number.isFinite(n))return '—';
  const whole=Math.max(0,Math.round(n));
  const day=Math.floor(whole/86400), s=whole%86400;
  return `${day?`+${day}일 `:''}${String(Math.floor(s/3600)).padStart(2,'0')}:${String(Math.floor(s%3600/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`;
};

// The plot is accompanied by real buttons with the same values. Keyboard and
// touch users get the identical drill-down without needing an SVG hit target.
export function hourlyChart(doc, rows, observed, onPick) {
  const wrap=el(doc,'div',{class:'oa-hourly'}), width=720,height=182,left=34,bottom=150;
  const max=Math.max(1,...rows.flatMap(r=>[r.planned_arrivals,r.actual_arrivals]));
  const graph=svg(doc,'svg',{viewBox:`0 0 ${width} ${height}`,role:'img','aria-label':'시간대별 계획 착륙과 실제 착륙 비교, 아래 시간 버튼으로 상세 조회'},
    svg(doc,'title',{text:'계획 착륙(회색) / 실제 착륙(청록), 단위 편'}));
  for(let tick=0;tick<=3;tick++){
    const y=bottom-tick*42;
    graph.append(svg(doc,'line',{x1:left,y1:y,x2:width-8,y2:y,stroke:'#ffffff14'}),
      svg(doc,'text',{x:left-6,y:y+4,'text-anchor':'end',class:'oa-axis',text:value(max*tick/3)}));
  }
  const step=(width-left-8)/Math.max(1,rows.length), buttons=el(doc,'div',{class:'oa-hour-buttons'});
  rows.forEach((r,i)=>{
    const x=left+i*step, future=r.hour_s>observed;
    if(r.hour_s<=observed&&observed<r.hour_s+3600)graph.append(svg(doc,'rect',{x,y:17,width:step,height:133,fill:'#7fe7df0c'}));
    for(const [series,offset,bar] of [['planned_arrivals',.12,'oa-bar-plan'],['actual_arrivals',.52,'oa-bar-actual']]){
      const h=r[series]/max*126;
      graph.append(svg(doc,'rect',{x:x+step*offset,y:bottom-h,width:Math.max(1,step*.31),height:h,rx:2,class:bar,opacity:future?.45:1}));
    }
    if(rows.length<27||i%Math.ceil(rows.length/24)===0)graph.append(svg(doc,'text',{x:x+step/2,y:171,'text-anchor':'middle',class:'oa-axis',text:`${Math.floor(r.hour_s/3600)}`}));
    buttons.append(el(doc,'button',{type:'button',class:'oa-hour-pick',title:`${clock(r.hour_s)} 계획 ${r.planned_arrivals}편, 실제 ${r.actual_arrivals}편`,
      'data-focus':`hour-${r.hour_s}`,onclick:()=>onPick(Math.floor(r.hour_s/3600)),text:`${Math.floor(r.hour_s/3600)}시 ${r.planned_arrivals}/${r.actual_arrivals}`}));
  });
  wrap.append(el(doc,'div',{class:'oa-legend'},el(doc,'span',{class:'oa-plan-key',text:'계획 착륙'}),el(doc,'span',{class:'oa-actual-key',text:'실제 착륙'}),el(doc,'span',{text:'단위: 편',title:'시간대를 누르면 상세 보기'})),el(doc,'div',{class:'oa-plot'},graph),buttons);
  return wrap;
}

export function rankingChart(doc, rows, {label,metric,format=value,onPick,limit=12,ceiling=null,empty='표시할 기록 없음'}) {
  const list=el(doc,'div',{class:'oa-rank'}), shown=rows.slice(0,limit);
  const max=ceiling||Math.max(1,...shown.map(r=>metric(r)||0));
  for(const row of shown){
    const amount=metric(row), bar=el(doc,'i',{class:'oa-rank-fill'});
    bar.style.width=`${Math.min(100,Math.max(0,(amount||0)/max*100))}%`;
    list.append(el(doc,'button',{class:'oa-rank-row',type:'button',onclick:()=>onPick(row),
      'data-focus':label(row),
      'aria-label':`${label(row)}, ${format(amount)}, 비행편 보기`},
      el(doc,'span',{class:'oa-rank-label',text:label(row)}),el(doc,'span',{class:'oa-rank-track'},bar),
      el(doc,'strong',{text:format(amount)})));
  }
  if(!shown.length)list.append(el(doc,'p',{class:'oa-note',text:empty}));
  return list;
}

// Keep the aircraft's total on the common scale while dividing its filled
// length by each sortie's share of that total. Missing live detail is visible.
export function holdRankingChart(doc, rows, {segmentsFor,onPick,limit=15}) {
  const list=el(doc,'div',{class:'oa-rank oa-hold-rank'}),shown=rows.slice(0,limit);
  const max=Math.max(1,...shown.map(row=>row.hold_total_s||0));
  for(const row of shown){
    const total=Math.max(0,row.hold_total_s||0),segments=segmentsFor(row);
    const fill=el(doc,'i',{class:'oa-rank-fill oa-hold-fill'});
    fill.style.width=`${Math.min(100,total/max*100)}%`;
    if(Array.isArray(segments)){
      const valid=segments.filter(s=>Number.isFinite(s.hold_s)&&s.hold_s>0);
      const known=valid.reduce((sum,s)=>sum+s.hold_s,0);
      const scale=Math.max(total,known,1);
      for(const s of valid){
        const part=el(doc,'span',{class:'oa-hold-segment',title:`${s.flight_id}, 공중 대기 ${minutes(s.hold_s)}, ${value(s.hold_s/scale*100,1)}%`,
          'aria-hidden':'true','data-flight-id':s.flight_id});
        part.style.width=`${s.hold_s/scale*100}%`;
        fill.append(part);
      }
      if(total>known+0.05){
        const pending=el(doc,'span',{class:'oa-hold-segment oa-hold-pending',title:`최근 공중 대기 ${minutes(total-known)}, 비행편별 구간 갱신 중`,'aria-hidden':'true'});
        pending.style.width=`${(total-known)/scale*100}%`;fill.append(pending);
      }
    }
    const track=el(doc,'span',{class:'oa-rank-track',title:segments===undefined?'비행편별 대기 시간 불러오는 중':undefined},fill);
    list.append(el(doc,'button',{class:'oa-rank-row',type:'button',onclick:()=>onPick(row),'data-focus':row.id,
      'aria-label':`${row.id}, 누적 공중 대기 ${minutes(total)}, 대기 발생 ${row.held_sorties||0}편, 전체 비행편 보기`},
      el(doc,'span',{class:'oa-rank-label',text:row.id}),track,el(doc,'strong',{text:minutes(total)})));
  }
  if(!shown.length)list.append(el(doc,'p',{class:'oa-note',text:'표시할 기록 없음'}));
  return list;
}
