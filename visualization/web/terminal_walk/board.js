// Use the same rows on the wall and in the accessible, scrollable timetable.
const labels={
  scheduled:['예정','Scheduled'],boarding:['탑승 안내','Boarding'],late:['지연','Delayed'],
  cancelled:['취소','Cancelled'],departed:['출발','Departed'],arrived:['도착','Arrived'],
  enroute:['운항 중','En route'],airborne:['비행 중','Airborne'],landed:['착륙','Landed'],
  holding:['착륙 대기','Holding'],approach:['접근','Approach'],landing:['착륙 중','Landing'],
  taxi:['지상 이동','Taxiing'],
};
const pad=n=>String(n).padStart(2,'0');
export function clock(seconds,short=false) {
  if(!Number.isFinite(seconds))return '––';
  const s=Math.floor(Math.max(0,seconds));
  return pad(Math.floor(s/3600)%24)+':'+pad(Math.floor(s/60)%60)+(short?'':':'+pad(s%60));
}
export function messages(feed,t,translate=x=>x) {
  const empty=feed?.state==='loading'?t('운항 계획 불러오는 중','Loading flights'):
    feed?.state==='error'?t('시간표 연결 재시도 중','Reconnecting to schedule'):
    feed?.state==='empty'?t('연결된 운항 일정 없음','No linked schedule'):
    !feed?t('비행 시뮬레이션 실내 관람','Flight simulator tour'):t('예정 운항 없음','No scheduled flights');
  const rows=(feed?.board()??[]).map(row=>{
    const status=t(...(labels[row.status]??labels.scheduled));
    const delay=row.delay?' +'+row.delay+t('분',' min'):'';
    return {...row,time:clock(row.time_s,true),counterpart_name:translate(row.counterpart_name||row.counterpart||''),
      status_text:status+delay};
  });
  const departures=rows.filter(r=>r.direction==='departure'),arrivals=rows.filter(r=>r.direction==='arrival');
  return {clock:clock(feed?.time,true),departures,arrivals,empty};
}

export function paintTimetable(hud,board) {
  const {t,feed,el,button,body}=hud;
  const departures=hud.direction==='departure',rows=departures?[...board.departures]:board.arrivals;
  // Keep the selected departure in sight when it moves to the completed end of the timetable.
  const chosen=departures&&hud.selected?rows.findIndex(r=>r.flight_id===hud.selected):-1;
  if(chosen>0)rows.unshift(rows.splice(chosen,1)[0]);
  const digest=JSON.stringify([hud.direction,hud.selected,board.empty,rows.map(r=>[r.flight_id,r.gate,r.status_text,r.time,r.passengers,r.nextService,r.actual])]);
  if(digest===hud.boardKey)return;
  hud.boardKey=digest;
  const keys=[t('시각','Time'),t('편명','Flight'),departures?t('목적지','To'):t('출발지','From'),
    t('탑승구','Gate'),t('상태','Status')];
  const line=(tag,values)=>{
    const row=el('div','tw-row');
    row.setAttribute('role','row');
    for(const v of values){
      const cell=el('span');
      cell.setAttribute('role',tag);
      if(v?.nodeType)cell.append(v);else cell.textContent=v??'–';
      row.append(cell);
    }
    return row;
  };
  const previous=body.scrollTop;
  const header=line('columnheader',keys);
  const items=[header];
  for(const r of rows){
    const here=feed.kind==='watch'&&r.actual==null&&r.status!=='cancelled';
    const show=here?button(r.time,()=>{
      const when=r.time_s-(departures?900:120);
      feed.seek(when-feed.time);hud.toggle('board',false);
      if(departures&&r.status!=='cancelled')hud.selectGate(r.gate??'',r.flight_id,r.nextService);
    },'tw-jump'):r.time;
    if(here)show.title=t(departures?'출발 15분 전으로 이동':'도착 2분 전으로 이동',
      departures?'View 15 min before departure':'View 2 min before arrival');
    const found=hud.floor.lifts.find(l=>l.gate===r.gate);
    const selectable=departures&&r.status!=='cancelled';
    const follow=()=>hud.selectGate(found?r.gate:'',selectable?r.flight_id:null,r.nextService);
    const gate=found?button(r.gate,follow,'tw-gate'):r.gate;
    if(found)gate.title=t('탑승구 길 안내','Show gate direction');
    const flight=selectable?button(r.flight_id,follow,'tw-flight'):el('span','tw-flight',r.flight_id);
    if(selectable)flight.title=t('탑승 현황과 탑승구 안내','Boarding progress and gate directions');
    const count=r.passengers??(r.recorded?r.seats:null);
    if(Number.isInteger(count)){
      const note=(r.passengers==null?t('추정 ','Est. '):'')+count+t('명',' pax');
      flight.append(el('small','',note));
    }
    const status=el('span','tw-status',r.status_text);
    if(Number.isFinite(r.actual))status.append(el('small','',t('실제 ','Actual ')+clock(r.actual,true)));
    else if(r.nextService)status.append(el('small','',t('다음 운항일','Next service day')));
    const row=line('cell',[show,flight,r.counterpart_name,gate,status]);
    if(departures&&r.flight_id===hud.selected)row.setAttribute('aria-current','true');
    row.dataset.status=r.delay?'late':r.status;
    items.push(row);
  }
  if(!rows.length)items.push(el('p','tw-empty',board.empty));
  body.replaceChildren(...items);
  body.scrollTop=previous;
}
