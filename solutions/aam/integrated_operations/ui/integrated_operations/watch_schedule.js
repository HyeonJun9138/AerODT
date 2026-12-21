import {buildElement,updateReadout} from '../../../../../platform/web/dom_builder.js';
import {DAY,clockText} from './watch_day.js';

const PAGE=30;
const time=s=>Number.isFinite(s)?clockText(s,true):'—';
const byDeparture=(a,b)=>a.scheduled-b.scheduled||a.id.localeCompare(b.id);

// A repeated plan is known for the next operating day. None of the
// previous day's actual movements belong to it.
function matchingFlights(day,{port='',hour='',query=''}){
  const q=query.trim().toLowerCase();
  return day.flights.filter(f=>Number.isFinite(f.scheduled)&&
    (hour===''||Math.floor(f.scheduled/3600)%24===Number(hour))&&
    (!port||port===f.origin||port===f.destination)&&
    (!q||[f.id,f.aircraft,f.origin,f.destination,day.ports[f.origin].name,day.ports[f.destination].name,f.ferry?'회송 ferry':'']
      .join(' ').toLowerCase().includes(q))).sort(byDeparture);
}

export function departureBoard(day,now,filters={},list=matchingFlights(day,filters)){
  const full=filters.full;
  const start=list.findIndex(f=>f.scheduled>=now);
  // The final departure can be delayed, airborne or still taxiing in.
  if(!full&&start<0){
    const active=list.filter(f=>f.in_block>now);
    if(active.length)return {nextDay:false,rows:active};
  }
  const nextDay=!full&&start<0&&list.length>0;
  const rows=full||nextDay?list:list.slice(Math.max(0,start));
  return {nextDay,rows};
}

export function flightProgress(f,now,nextDay){
  if(nextDay)return 'planned';
  if(f.in_block!=null&&f.in_block<=now)return 'parked';
  if(f.arrival!=null&&f.arrival<=now)return 'landed';
  if(f.departure!=null&&f.departure<=now)return 'departed';
  return f.scheduled<now?'unconfirmed':'planned';
}

export function schedulePanel(document,t){
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  const button=(text,onclick)=>el('button',{type:'button',class:'adt-btn',text,onclick});
  let area,matches,dayIndex,current,full=false,page=0,lastSecond=-1,stamp='';
  const reset=()=>{page=0;matches=null;stamp='';refresh();};
  const query=el('input',{type:'search',class:'adt-input','aria-label':t('일정 검색','Search schedule'),
    placeholder:t('편명, 기체, 버티포트 검색','Flight, aircraft or port'),oninput:reset});
  const select=el('select',{class:'adt-select','aria-label':t('버티포트 선택','Select vertiport'),onchange:reset});
  const detail=button(t('버티포트 정보','Port details'),()=>view.openPort?.(select.value));
  const hour=el('select',{class:'adt-select','aria-label':t('계획 출발 시간대','Scheduled departure hour'),onchange:reset});
  const remaining=button(t('다음 일정','Upcoming'),()=>{full=false;reset();});
  const entire=button(t('운항일 전체','Full day'),()=>{full=true;reset();});
  const heading=el('strong'),total=el('span');
  const list=el('div',{class:'aw-plan-list',tabindex:0,'aria-label':t('계획 출발 및 착륙 시각','Planned departure and landing times')});
  const prev=button(t('이전','Previous'),()=>{page--;list.scrollTop=0;refresh();});
  const next=button(t('다음','Next'),()=>{page++;list.scrollTop=0;refresh();});
  const counter=el('span');
  const statuses={parked:t('주기 완료','Parked'),landed:t('착륙','Landed'),departed:t('출발','Departed'),
    planned:t('예정','Planned'),unconfirmed:t('출발 미확인','Unconfirmed')};
  const node=el('section',{class:'aw-plan',hidden:'', 'aria-label':t('운항 일정','Flight schedule')},
    el('div',{class:'aw-plan-period'},remaining,entire),
    el('div',{class:'aw-plan-ports'},select,detail),el('div',{class:'aw-plan-search'},query,hour),
    el('div',{class:'aw-line','aria-live':'polite'},heading,total),
    el('div',{class:'aw-plan-columns'},el('span',{text:t('계획 시각','Planned'),title:t('출발 / 착륙','Dep / Land')}),
      el('span',{text:t('노선 · 편명 / 기체','Route · Flight / Aircraft')}),el('span',{text:t('상태','Status')})),
    list,el('div',{class:'aw-plan-pages'},prev,counter,next));

  function refresh(){
    if(!area)return;
    detail.disabled=!select.value;
    detail.title=detail.disabled?t('버티포트를 먼저 선택하세요','Choose a vertiport first'):'';
    remaining.setAttribute('aria-pressed',String(!full));
    entire.setAttribute('aria-pressed',String(full));
    matches??=matchingFlights(area,{port:select.value,hour:hour.value,query:query.value});
    const {rows,nextDay}=departureBoard(area,current,{full},matches);
    const pages=Math.ceil(rows.length/PAGE);
    page=Math.max(0,Math.min(page,pages-1));
    const visible=rows.slice(page*PAGE,(page+1)*PAGE);
    const date=new Date((dayIndex+Number(nextDay))*DAY*1000).toISOString().slice(5,10).replace('-','.');
    const title=nextDay?t('다음 운항일','Next service day'):t('운항일','Service day');
    updateReadout(heading,title+' · '+date+' KST');
    updateReadout(total,rows.length.toLocaleString('en-US')+t('편',' flights'));
    prev.disabled=page===0;next.disabled=page+1>=pages;
    updateReadout(counter,(pages?page+1:0)+' / '+pages);
    const status=visible.map(f=>flightProgress(f,current,nextDay));
    const key=visible.map((f,i)=>f.id+status[i]).join('|')||'empty';
    if(stamp===key)return;
    if(!stamp)list.scrollTop=0;
    stamp=key;
    if(!rows.length){
      list.replaceChildren(el('p',{text:t('조건에 맞는 일정이 없습니다.','No matching flights.')}));
      return;
    }
    list.replaceChildren(...visible.map((f,i)=>el('div',{class:'aw-plan-row','data-status':status[i]},
      el('div',{},el('b',{text:time(f.scheduled)}),el('small',{text:time(f.planned_landing)})),
      el('div',{},el('strong',{text:(f.ferry?t('회송 · ','Ferry · '):'')+area.ports[f.origin].name+' → '+area.ports[f.destination].name}),
        el('small',{text:f.id+' · '+f.aircraft})),
      el('span',{text:statuses[status[i]]},status[i]==='parked'&&el('small',{text:clockText(f.in_block),title:f.stand})))));
  }
  const view={node,reset(){
    query.value='';select.value='';hour.value='';full=false;page=0;matches=null;stamp='';lastSecond=-1;
  },selectPort(id){
    view.reset();select.value=id;refresh();
  },paint(day,now,index){
    if(!day)return;
    if(area!==day){
      area=day;view.reset();
      const options=Object.entries(day.ports).sort((a,b)=>a[1].name.localeCompare(b[1].name));
      select.replaceChildren(el('option',{value:'',text:t('모든 버티포트','All vertiports')}),
        ...options.map(([id,p])=>el('option',{value:id,text:p.name+' · '+id})));
      const hours=day.flights.filter(f=>Number.isFinite(f.scheduled)).map(f=>Math.floor(f.scheduled/3600));
      hour.replaceChildren(el('option',{value:'',text:t('모든 시간','All hours')}),
        ...[...new Set(hours)].sort((a,b)=>a-b).map(h=>el('option',{value:h%24,text:time(h*3600)+'–'+time(h*3600+3540)})));
    }
    if(dayIndex!==index){page=0;stamp='';lastSecond=-1;}
    dayIndex=index;current=now;
    if(lastSecond===Math.floor(now))return;
    lastSecond=Math.floor(now);refresh();
  }};
  return view;
}
