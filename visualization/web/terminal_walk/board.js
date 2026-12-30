// The same rows on the wall and in the timetable of the panel.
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
    feed?.state==='error'?t('시간표 다시 연결 중','Reconnecting to the timetable'):
    t('예정 운항 없음','No scheduled flights');
  const rows=(feed?.board()??[]).map(row=>{
    const status=t(...(labels[row.status]??labels.scheduled));
    const delay=row.delay?' +'+row.delay+t('분',' min'):'';
    return {...row,time:clock(row.time_s,true),counterpart_name:translate(row.counterpart_name||row.counterpart||''),
      status_text:status+delay};
  });
  const departures=rows.filter(r=>r.direction==='departure'),arrivals=rows.filter(r=>r.direction==='arrival');
  return {clock:clock(feed?.time,true),departures,arrivals,empty};
}

// The rows of the panel 시간표. A departure is followed when it is pressed; on the monitored day the time of a flight still
// to come leads to the minutes before it.
export function paintTimetable(hud,board) {
  const {t,feed,el,body}=hud;
  const departures=hud.direction==='departure',rows=departures?[...board.departures]:board.arrivals;
  // The followed departure stays in sight when it moves to the completed end of the timetable.
  const chosen=departures&&hud.selected?rows.findIndex(r=>r.flight_id===hud.selected):-1;
  if(chosen>0)rows.unshift(rows.splice(chosen,1)[0]);
  const digest=JSON.stringify([hud.direction,hud.selected,board.empty,rows.map(r=>[r.flight_id,r.gate,r.status_text,r.time,r.passengers,r.nextService,r.actual])]);
  if(digest===hud.boardKey)return;
  hud.boardKey=digest;
  const press=(node,title,action)=>{node.type='button';node.title=title;node.onclick=action;return node;};
  const previous=body.scrollTop;
  const items=rows.map(r=>{
    const lift=hud.floor.lifts.some(l=>l.gate===r.gate),followed=departures&&r.status!=='cancelled';
    const follow=()=>hud.selectGate(lift?r.gate:'',followed?r.flight_id:null,r.nextService);
    const ahead=feed.kind==='watch'&&r.actual==null&&r.status!=='cancelled';
    const time=ahead?press(el('button','tw-row__time',r.time),departures?t('출발 15분 전으로','15 min before departure'):t('도착 2분 전으로','2 min before arrival'),()=>{
      feed.seek(r.time_s-(departures?900:120)-feed.time);hud.toggle('board',false);
      if(followed)hud.selectGate(r.gate??'',r.flight_id,r.nextService);
    }):el('span','tw-row__time',r.time);
    const count=r.passengers??(r.recorded?r.seats:null);
    const about=[r.flight_id,r.gate,Number.isInteger(count)?(r.passengers==null?t('약 ','about '):'')+count+t('명',' people'):null].filter(Boolean).join(', ');
    const main=el(followed||lift?'button':'span','tw-row__main',el('strong','',r.counterpart_name),el('small','',about));
    if(followed||lift)press(main,followed?t('탑승 현황과 길 안내','Boarding and the way'):t('길 안내','The way'),follow);
    const end=el('span','tw-row__end',el('span','',r.status_text));
    if(Number.isFinite(r.actual))end.append(el('small','',clock(r.actual,true)));
    else if(r.nextService)end.append(el('small','',t('다음 운항일','Next day')));
    const row=el('div','tw-row',time,main,end);
    if(departures&&r.flight_id===hud.selected)row.setAttribute('aria-current','true');
    row.dataset.status=r.delay?'late':r.status;
    return row;
  });
  body.replaceChildren(...(items.length?items:[hud.parts.empty(document,board.empty)]));
  body.scrollTop=previous;
}
