// The studio's charts: small DOM and SVG builders that take the analysis result
// as it came from the server. No chart library; colours come from the tokens.
// Words and numbers on a chart are page text, so they keep their size however
// wide the panel is; only the bars and lines stretch.
const NS='http://www.w3.org/2000/svg';
const svgEl=(document,tag,attrs={},text)=>{
  const node=document.createElementNS(NS,tag);
  for(const [name,value] of Object.entries(attrs))if(value!==undefined&&value!==null)node.setAttribute(name,String(value));
  if(text!==undefined)node.textContent=text;
  return node;
};
const el=(document,tag,className,text)=>{
  const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;
};
export const number=(value,digits=0)=>Number(value??0).toLocaleString('ko-KR',{maximumFractionDigits:digits,minimumFractionDigits:0});
export const percent=value=>`${Math.round((value??0)*100)}%`;
export const money=(value,currency='KRW')=>currency==='KRW'?`${number(value)}원`:`${number(value)} ${currency}`;
export function duration(seconds){
  const s=Math.round(seconds??0);
  if(s<60)return `${s}초`;
  const m=Math.floor(s/60),r=s%60;
  return r?`${m}분 ${r}초`:`${m}분`;
}

// Arrivals and departures an hour, stacked, with the total above each bar.
export function hourlyChart(document,hourly){
  const peak=Math.max(1,...hourly.map(row=>row.movements)),count=Math.max(1,hourly.length);
  const chart=el(document,'div','vs-chart vs-hourly');
  chart.setAttribute('role','img');chart.setAttribute('aria-label',`시간대별 처리량. 가장 많은 시간 ${peak}회`);
  chart.style.setProperty('--n',String(count));chart.style.setProperty('--digits',String(String(peak).length));
  const scale=el(document,'div','vs-hourly__scale'),plot=el(document,'div','vs-hourly__plot'),axis=el(document,'div','vs-hourly__axis');
  for(const tick of [0,.5,1]){
    const value=Math.round(peak*tick),at=String(value/peak);
    const rule=el(document,'span','vs-chart-rule');rule.style.setProperty('--at',at);plot.append(rule);
    const label=el(document,'span','vs-chart-tick',String(value));label.style.setProperty('--at',at);scale.append(label);
  }
  hourly.forEach((row,index)=>{
    const column=el(document,'div','vs-hourly__col');column.setAttribute('title',`${index+1}번째 시간, 도착 ${row.arrivals}, 출발 ${row.departures}`);
    if(hourly.length<=16)column.append(el(document,'span','vs-chart-value',String(row.movements)));
    const stack=el(document,'div','vs-hourly__stack');stack.style.setProperty('--h',String(row.movements/peak));
    const departures=el(document,'span','vs-bar-departure'),arrivals=el(document,'span','vs-bar-arrival');
    departures.style.setProperty('flex-grow',String(row.departures));arrivals.style.setProperty('flex-grow',String(row.arrivals));
    stack.append(departures,arrivals);column.append(stack);plot.append(column);
    axis.append(el(document,'span','vs-chart-tick',hourly.length<=12||index%2===0?String(index+1):''));
  });
  chart.append(scale,plot,axis);
  return chart;
}

// A labelled list of horizontal bars: usage of each FATO, stand or link.
// `stacked` puts long names on their own line above the bar. onPick(row): a press on a row shows the place.
export function usageBars(document,rows,{value=row=>row.utilization,label=row=>row.id,note=()=>'',stacked=false,onPick=null}={}){
  const list=el(document,'div',stacked?'vs-usage vs-usage--stacked':'vs-usage');
  for(const row of rows){
    const item=el(document,onPick?'button':'div','vs-usage__row'),amount=Math.max(0,Math.min(1,value(row)));
    const track=el(document,'div','vs-usage__track'),fill=el(document,'div','vs-usage__fill');
    fill.style.setProperty('width',`${(amount*100).toFixed(1)}%`);
    if(amount>=.85)fill.dataset.level='high';else if(amount>=.6)fill.dataset.level='busy';
    track.append(fill);
    const name=el(document,'span','vs-usage__label',label(row));name.setAttribute('title',label(row));
    item.append(name,track,el(document,'span','vs-usage__value',percent(amount)),
      el(document,'span','vs-usage__note',note(row)));
    if(onPick){item.setAttribute('type','button');item.onclick=()=>onPick(row);}
    list.append(item);
  }
  return list;
}

// What each resource could carry against what the schedule achieved.
export function limitBars(document,limits,achieved){
  const names={fato:'FATO 한계',stand:'주기장 한계',demand:'수요',free_ground:'유도로별 한 대씩'};
  const entries=Object.entries(limits.turnarounds_per_hour),top=Math.max(achieved,...entries.map(([,v])=>v),1);
  const list=el(document,'div','vs-limits');
  const row=(name,value,state)=>{
    const item=el(document,'div','vs-limits__row');if(state)item.dataset.state=state;
    const track=el(document,'div','vs-usage__track'),fill=el(document,'div','vs-usage__fill');
    fill.style.setProperty('width',`${(value/top*100).toFixed(1)}%`);track.append(fill);
    item.append(el(document,'span','vs-usage__label',name),track,el(document,'span','vs-usage__value',`${number(value,1)}회/시`));
    list.append(item);
  };
  for(const [key,value] of entries)row(names[key]??key,value,key===limits.limiting||(key==='free_ground'&&limits.limiting==='ground')?'limiting':'');
  row('실제 회전',achieved,'achieved');
  return list;
}

// Occupancy over the replay window, one row per FATO or stand: the time axis and
// the row names as page text, the bars in an SVG that stretches to the width.
export function gantt(document,result){
  const windowS=result.timeline.window_s,flights=result.timeline.flights,ops=result.operations;
  const rows=[...result.design.fatos.map(f=>f.id),...result.design.stands.map(s=>s.id)];
  const rowIndex=new Map(rows.map((id,i)=>[id,i]));
  const rowH=16,width=1000,height=rows.length*rowH,x=t=>Math.min(1,Math.max(0,t/windowS))*width;
  const chart=el(document,'div','vs-gantt');
  chart.setAttribute('role','img');chart.setAttribute('aria-label',`${number(windowS/3600,2)}시간의 자원 점유`);
  const axis=el(document,'div','vs-gantt__axis'),names=el(document,'div','vs-gantt__names');
  const svg=svgEl(document,'svg',{class:'vs-chart vs-chart--gantt',viewBox:`0 0 ${width} ${height}`,preserveAspectRatio:'none','aria-hidden':'true'});
  svg.style.setProperty('height',`${height}px`);
  const step=[600,900,1800,3600,7200,10800,14400,21600].find(s=>windowS/s<=6)??21600;
  const ticks=[0];
  for(let t=step;t<windowS-step/3;t+=step)ticks.push(t);
  ticks.push(windowS);
  for(const t of ticks){
    svg.append(svgEl(document,'line',{class:'vs-chart-rule',x1:x(t),x2:x(t),y1:0,y2:height}));
    const label=el(document,'span','vs-chart-tick',windowS>=14400?`${number(t/3600,1)}시간`:`${number(t/60,1)}분`);
    label.style.setProperty('--at',String(x(t)/width));if(t===0)label.dataset.edge='start';else if(t===windowS)label.dataset.edge='end';
    axis.append(label);
  }
  rows.forEach((id,index)=>{
    names.append(el(document,'span','vs-chart-tick',id));
    if(index%2===0)svg.append(svgEl(document,'rect',{class:'vs-gantt-band',x:0,y:index*rowH,width,height:rowH}));
  });
  // On long, busy runs one SVG path per resource and activity preserves the
  // intervals without creating tens of thousands of separate interactive nodes.
  const dense=flights.length>1000,groups=new Map();
  const bar=(row,start,end,cls,title)=>{
    const index=rowIndex.get(row);if(index==null||start==null||end==null||start>=windowS||end<=start)return;
    if(dense){
      const key=`${row}/${cls}`;
      if(!groups.has(key))groups.set(key,{row,cls,rects:[]});
      const from=x(start).toFixed(3),to=x(end).toFixed(3),y=index*rowH+2;
      groups.get(key).rects.push(`M${from} ${y}H${to}v${rowH-4}H${from}Z`);
      return;
    }
    const rect=svgEl(document,'rect',{class:cls,x:x(start),y:index*rowH+2,width:Math.max(1,x(end)-x(start)),height:rowH-4});
    rect.append(svgEl(document,'title',{},title));svg.append(rect);
  };
  for(const f of flights){
    if(f.at_stand_s==null&&f.landing_s==null&&f.takeoff_s==null)continue;
    bar(f.arrival_fato,f.taxi_in_s,f.arrival_fato_clear_s,'vs-gantt-reserved',`${f.aircraft} 착륙 후 이탈과 분리`);
    bar(f.departure_fato,f.departure_fato_reserved_s,f.takeoff_s,'vs-gantt-reserved',`${f.aircraft} 출발 진입 예약`);
    bar(f.departure_fato,f.airborne_s,f.departure_fato_clear_s,'vs-gantt-reserved',`${f.aircraft} 이륙 후 분리`);
    if(f.landing_s!=null)bar(f.arrival_fato,f.landing_s,f.taxi_in_s,'vs-gantt-landing',`${f.aircraft} 착륙`);
    if(f.takeoff_s!=null)bar(f.departure_fato,f.takeoff_s,f.takeoff_s+ops.takeoff_s,'vs-gantt-takeoff',`${f.aircraft} 이륙`);
    if(f.at_stand_s==null)continue;
    bar(f.stand,f.landing_s,f.at_stand_s,'vs-gantt-reserved',`${f.aircraft} 도착 주기장 예약`);
    bar(f.stand,f.taxi_out_s,f.stand_release_s,'vs-gantt-reserved',`${f.aircraft} 주기장 이탈과 교대`);
    const leave=f.taxi_out_s??windowS;
    bar(f.stand,f.at_stand_s,Math.min(leave,f.ready_s),'vs-gantt-turn',`${f.aircraft} 턴어라운드`);
    if(leave>f.ready_s)bar(f.stand,f.ready_s,leave,'vs-gantt-wait',`${f.aircraft} 출발 대기`);
  }
  for(const {row,cls,rects} of groups.values()){
    const path=svgEl(document,'path',{class:cls,d:rects.join('')});
    path.append(svgEl(document,'title',{},`${row}, ${number(rects.length)}개 점유 구간`));
    svg.append(path);
  }
  const cursor=svgEl(document,'line',{class:'vs-gantt-cursor',x1:0,x2:0,y1:0,y2:height});
  svg.append(cursor);
  chart.append(axis,names,svg);
  chart.setTime=t=>{const at=x(t);cursor.setAttribute('x1',String(at));cursor.setAttribute('x2',String(at));};
  return chart;
}
