// Editors read the current study at change time. Updating one allocation or OD
// row must preserve the other rows, including fields introduced by the server.
import {turnaroundFlow} from '../vertiport_studio/turnaround_flow.js';
const DEMAND=[['flights','편수'],['passengers','여객'],['schedule','직접 편성']];
const PAGE_SIZE=6;
export const hhmm=value=>{
  const second=Math.round(value*60),parts=[Math.floor(second/3600)%24,Math.floor(second/60)%60];
  if(second%60)parts.push(second%60);
  return parts.map(v=>String(v).padStart(2,'0')).join(':');
};
const portName=p=>`${p.name} (${p.id})`;
const note=(s,text)=>s.h('p',{class:'vs-note',text});
// The explanation of a field lives in its tooltip, not under it.
const tip=(node,text)=>{node.title=text;return node;};
const whole=(s,value,label,min,max,onChange)=>s.numberInput(value,{min,max,step:1,label,onChange:v=>onChange(Math.round(v))});

function timeInput(s,value,label,onChange,{end=false,precise=false}={}){
  const input=s.h('input',{type:'time',class:'vs-input rs-time',value:hhmm(value),'aria-label':label,step:precise?1:60});
  input.onchange=()=>{
    if(!input.value){input.value=hhmm(value);return;}
    const [h,m,sec=0]=input.value.split(':').map(Number),v=h*60+m+sec/60;
    onChange(end&&v===0?1440:v);
  };
  return input;
}

// A folded section. Its title may carry its explanation as a tooltip: ['제목','설명'].
export function disclosure(s,key,title,summary,...children){
  s.trafficSections??=new Map();
  const [text,explain]=Array.isArray(title)?title:[title];
  const panel=s.h('details',{class:'rs-disclosure',open:s.trafficSections.get(key)},
    s.h('summary',{title:explain},s.h('span',{text}),summary?s.h('small',{text:summary}):null),
    s.h('div',{class:'rs-disclosure__body'},...children));
  panel.ontoggle=()=>{if(panel.isConnected)s.trafficSections.set(key,panel.open);};
  return panel;
}

// Search matches the complete collection. Only the selected page creates
// DOM controls, including for a study with thousands of scheduled departures.
export function pagedRows(s,key,label,rows,searchText,render,{size=PAGE_SIZE}={}){
  const h=s.h.bind(s);s.trafficPages??=new Map();
  if(!s.trafficPages.has(key))s.trafficPages.set(key,{page:0,query:''});
  const state=s.trafficPages.get(key);
  const body=h('div',{class:'rs-page-rows'}),count=h('span',{class:'rs-page-count','aria-live':'polite'});
  const search=h('input',{type:'search',class:'vs-input rs-search',value:state.query,placeholder:label,'aria-label':label});
  const prev=s.button('이전',{title:label+' 이전 페이지',onclick:()=>{state.page--;paint();}});
  const next=s.button('다음',{title:label+' 다음 페이지',onclick:()=>{state.page++;paint();}});
  function paint(){
    const query=state.query.trim().toLocaleLowerCase();
    const selected=rows.map((row,index)=>({row,index})).filter(({row})=>!query||searchText(row).toLocaleLowerCase().includes(query));
    const last=Math.max(0,Math.ceil(selected.length/size)-1);
    state.page=Math.max(0,Math.min(last,state.page));
    const start=size*state.page;
    body.replaceChildren(...selected.slice(start,start+size).map(({row,index})=>render(row,index)));
    count.textContent=selected.length?`${start+1}–${Math.min(start+size,selected.length)} / ${selected.length}`:'결과 없음';
    prev.disabled=state.page===0;next.disabled=state.page===last;
  }
  search.oninput=()=>{state.query=search.value;state.page=0;paint();};
  paint();
  return h('div',{class:'rs-paged'},rows.length>size||state.query?search:null,body,
    rows.length>size||state.query?h('div',{class:'rs-pagination'},count,prev,next):null);
}

function replaceAt(rows,index,patch){
  return rows.map((row,i)=>i===index?{...row,...patch}:row);
}
function newType(s){
  const types=s.traffic.fleet??[],ids=new Set(types.map(t=>t.id));
  let n=types.length+1;
  while(ids.has('type_'+n))n++;
  return {id:n===1?'airtaxi':'type_'+n,name:n===1?'에어택시':`기종 ${n}`,count:1,
    seats:s.traffic.seats??4,cruise_mps:s.traffic.cruise_mps??66.9,initial:{}};
}
function addedPage(s,key,length){
  s.trafficPages??=new Map();
  s.trafficPages.set(key,{page:Math.floor((length-1)/PAGE_SIZE),query:''});
}
function editableCount(s,value,label,min,max,change){
  const input=s.h('input',{type:'number',class:'vs-input',min,max,step:1,value:String(value??''),placeholder:'자동','aria-label':label});
  input.onchange=()=>{
    if(input.value===''){change(undefined);return;}
    const n=Number(input.value);
    if(!Number.isFinite(n)||!Number.isInteger(n)||n<min||n>max){input.reportValidity?.();input.value=value??'';return;}
    change(n);
  };
  return input;
}
function scheduleEditor(s,refresh){
  const h=s.h.bind(s),rows=s.traffic.schedule??[],ports=s.network.vertiports;
  const names=new Map(ports.map(p=>[p.id,p.name])),name=id=>names.get(id)??id;
  const list=h('datalist',{id:'rs-schedule-ports'},...ports.map(p=>h('option',{value:p.id,label:p.name})));
  const port=(row,key,index,change)=>{
    const input=h('input',{type:'text',class:'vs-input rs-port-code',value:row[key],list:'rs-schedule-ports',
      'aria-label':`${index+1}행 ${key==='origin'?'출발지':'도착지'}`,title:name(row[key])});
    input.onchange=()=>{
      const text=input.value.trim();
      const p=ports.find(v=>v.id.toLowerCase()===text.toLowerCase()||v.name===text);
      if(!p){input.value=row[key];s.say('목록에 없는 버티포트','caution','목록에 있는 버티포트 이름이나 ID 선택');return;}
      input.value=p.id;input.title=p.name;change(p.id);refresh();
    };
    return s.field(key==='origin'?'출발지':'도착지',input);
  };
  const items=pagedRows(s,'schedule','편성표 출발지와 도착지 검색',rows,r=>[r.origin,name(r.origin),r.destination,name(r.destination),hhmm(r.departure_minutes)].join(' '),(r,i)=>{
    const change=patch=>s.setTraffic({schedule:replaceAt(s.traffic.schedule,i,patch)});
    return h('div',{class:'rs-edit-row'},h('div',{class:'rs-edit-row__head'},
      h('strong',{text:`${name(r.origin)} → ${name(r.destination)}`}),s.button('',{quiet:true,icon:'trash',title:`${i+1}행 삭제`,
        onclick:()=>{s.setTraffic({schedule:s.traffic.schedule.filter((_,index)=>index!==i)});refresh();}})),
      h('div',{class:'rs-row-fields'},port(r,'origin',i,v=>change({origin:v})),port(r,'destination',i,v=>change({destination:v})),
        s.field('출발 시각',timeInput(s,r.departure_minutes,`${i+1}행 출발 시각`,v=>change({departure_minutes:v}),{precise:true})),
        s.field('요청 편수',editableCount(s,r.count,`${i+1}행 편수`,1,20000,v=>change({count:v})),'편'),
        tip(s.field('총 여객',editableCount(s,r.passengers,`${i+1}행 총 여객`,0,600000,v=>change({passengers:v})),'명'),
          '이 행 편수 전체의 인원, 편수와 여객 중 하나 입력')));
  });
  const add=s.button('운항 행 추가',{icon:'plus',onclick:()=>{
    const row={origin:ports[0].id,destination:ports[1].id,departure_minutes:s.traffic.start_minutes,count:1};
    const next=[...(s.traffic.schedule??[]),row];s.setTraffic({schedule:next});addedPage(s,'schedule',next.length);refresh();
  }});
  add.disabled=ports.length<2||rows.length>=20000;
  return h('div',{class:'rs-schedule-editor'},list,items,add,ports.length<2?note(s,'버티포트 2곳 이상 필요'):null);
}
function fleetEditor(s,refresh){
  const h=s.h.bind(s),t=s.traffic,ports=s.network.vertiports,types=t.fleet;
  const switcher=s.seg([['auto','자동 배치'],['custom','직접 편성']],Array.isArray(types)?'custom':'auto',id=>{
    if(id==='custom'&&types==null){s.setTraffic({fleet:s.customFleet??[newType(s)]});refresh();}
    if(id==='auto'&&types!=null){s.customFleet=s.traffic.fleet;s.setTraffic({fleet:null});refresh();}
  },'유한 기단 편성');
  if(types==null){
    // The start of the day under the automatic rule (route_fleet.py): half of each vertiport's stands, at least one.
    const parked=ports.reduce((sum,p)=>sum+Math.max(1,Math.floor(p.stands/2)),0),stands=ports.reduce((sum,p)=>sum+p.stands,0);
    return s.card(['유한 기단','자동 배치: 버티포트마다 주기장 절반(최소 1대)에 에어택시, 도착 기체는 턴어라운드 후 재배정'],switcher,
      s.field('처음 주기된 기체',s.h('strong',{class:'rs-fleet-count',text:`${parked}대`}),`/ 주기장 ${stands}면`),
      note(s,`버티포트 ${ports.length}곳마다 주기장 절반, 직접 편성에서 곳마다 바꾸기`));
  }
  const cards=types.map((type,i)=>{
    const update=patch=>s.setTraffic({fleet:replaceAt(s.traffic.fleet,i,patch)});
    const allocated=Object.values(type.initial??{}).reduce((a,b)=>a+b,0);
    const removed=Object.keys(type.initial??{}).filter(id=>!ports.some(p=>p.id===id));
    return h('div',{class:'rs-edit-row'},h('div',{class:'rs-edit-row__head'},h('strong',{text:type.name}),h('small',{text:type.id}),
      types.length>1?s.button('',{icon:'trash',quiet:true,title:`${type.name} 기종 삭제`,onclick:()=>{
        s.setTraffic({fleet:s.traffic.fleet.filter((_,index)=>index!==i)});refresh();}}):null),
      s.field('기종명',s.textInput(type.name,{label:`${type.id} 기종명`,onChange:name=>{update({name});refresh();}})),
      s.field('기종 ID',s.textInput(type.id,{label:`${type.id} 기종 ID`,maxLength:40,onChange:id=>{
        if(s.traffic.fleet.some((r,j)=>i!==j&&r.id===id)){s.say('중복된 기종 ID','caution');refresh();return;}
        update({id});refresh();
      }})),
      h('div',{class:'rs-row-fields'},s.field('보유 대수',whole(s,type.count,`${type.id} 보유 대수`,1,256,count=>{update({count});refresh();}),'대'),
        s.field('좌석',whole(s,type.seats,`${type.id} 좌석`,1,30,seats=>update({seats})),'석'),
        s.field('순항 속도',s.numberInput(type.cruise_mps,{min:5,max:150,step:.1,label:`${type.id} 순항 속도`,onChange:cruise_mps=>update({cruise_mps})}),'m/s')),
      disclosure(s,'allocation-'+type.id,['초기 주기장 배치','지정하지 않은 기체는 남은 주기장에 자동 배치'],`${allocated} / ${type.count}대 지정`,
        pagedRows(s,'initial-'+type.id,'초기 배치 버티포트 검색',ports,portName,p=>s.field(p.name,whole(s,type.initial?.[p.id]??0,`${type.id} ${p.id} 초기 대수`,0,Math.min(p.stands,type.count),count=>{
          const initial={...s.traffic.fleet[i].initial};if(count)initial[p.id]=count;else delete initial[p.id];
          update({initial});refresh();
        }),`/ ${p.stands}면`)),...removed.map(id=>s.button(`${id} 배정 해제`,{quiet:true,onclick:()=>{
          const initial={...s.traffic.fleet[i].initial};delete initial[id];update({initial});refresh();
        }}))));
  });
  const add=s.button('기종 추가',{icon:'plus',onclick:()=>{s.setTraffic({fleet:[...s.traffic.fleet,newType(s)]});refresh();}});
  add.disabled=types.length>=32;
  return s.card('유한 기단',switcher,...cards,add);
}

export function renderTrafficEditor(s){
  if(!s.traffic||!s.options){s.operatePane.replaceChildren();return;}
  const t={...s.options.traffic,...s.traffic},mode=t.demand_mode??'flights',h=s.h.bind(s),refresh=()=>s.renderOperate();
  const update=(key,value)=>s.setTraffic({[key]:value});
  const redraw=(key,value)=>{update(key,value);refresh();};
  const num=(key,label,unit,min,max,step=1)=>s.field(label,s.numberInput(t[key],{min,max,step,label,onChange:v=>update(key,v)}),unit);
  const changeMode=id=>{update('demand_mode',id);refresh();};
  const profile=t.hourly_weights??s.options.hourly_departure_pct;
  const hours=h('div',{class:'rs-hours'},...profile.map((w,i)=>s.field(String(i).padStart(2,'0')+'시',s.numberInput(w,{
    min:0,max:100000,step:'any',label:`${i}시 출발 가중치`,onChange:value=>{
      const weights=[...(s.traffic.hourly_weights??profile)];weights[i]=value;update('hourly_weights',weights);
    }}))));
  const weights=pagedRows(s,'weights','수요 비중 버티포트 검색',s.network.vertiports,portName,p=>s.field(p.name,s.numberInput(t.weights?.[p.id]??1,{
    min:0,max:1000,step:.1,label:`${p.name} 수요 비중`,onChange:value=>update('weights',{...s.traffic.weights,[p.id]:value})})));
  const target=mode==='flights'?s.field('하루 운항 편수',whole(s,t.daily_flights,'하루 운항 편수',1,20000,v=>update('daily_flights',v)),'편')
    :mode==='passengers'?s.field('하루 여객',whole(s,t.daily_passengers??1920,'하루 여객 목표',0,600000,v=>update('daily_passengers',v)),'명')
    :scheduleEditor(s,refresh);
  const layers=t.altitude_layers??1,taxi=t.taxi_speed_mps??1.5;
  // What an aircraft does at a vertiport, in the order it happens (도착, 주기장, 출발), as VertiSim's 운영 설정 shows it:
  // the arrival and departure paths' speed, the pad times and spacing, the taxi and the turnaround, and how long an
  // arrival may wait for a pad.
  const flow=turnaroundFlow(s,{title:'이착륙과 턴어라운드 절차',
    totalTitle:'착륙부터 이륙까지: 착륙, 턴어라운드, 이륙의 합, 지상 이동은 버티포트마다 도면의 길이로 더해짐',
    columns:'minmax(0,6fr) minmax(0,2fr) minmax(0,4fr)',items:[
    {key:'approach',group:'도착',kind:'air',label:'입항 경로',value:t.terminal_mps,unit:'m/s',min:3,max:150,step:.1,note:'출항도 같은 속도',
      onChange:v=>redraw('terminal_mps',v),title:'FATO로 들어오고 나가는 경로 구간의 비행 속도'},
    {key:'hold',group:'도착',kind:'wait',label:'최대 공중 대기',value:Math.round(t.max_hold_s/6)/10,unit:'분',min:0,max:240,step:1,note:'넘으면 미운항',
      onChange:v=>redraw('max_hold_s',Math.round(v*60)),title:'도착 FATO를 공중에서 기다릴 수 있는 최대 시간'},
    {key:'management',group:'도착',kind:'wait',label:'도착 혼잡',choice:s.options.arrival_management,value:t.arrival_management,note:'기다리는 곳',
      onChange:v=>redraw('arrival_management',v)},
    {key:'landing',group:'도착',kind:'landing',label:'착륙',value:t.landing_s,unit:'초',min:0,max:600,step:1,seconds:t.landing_s,note:'FATO 점유',
      onChange:v=>redraw('landing_s',v)},
    {key:'arrival_separation',group:'도착',kind:'pad',label:'착륙 간격',value:t.arrival_separation_s,unit:'초',min:5,max:1800,step:5,note:'다음 착륙까지',
      onChange:v=>redraw('arrival_separation_s',v),title:'같은 FATO에서 다음 착륙까지의 최소 간격'},
    {key:'taxi_in',group:'도착',kind:'ground',label:'지상 이동',aria:'지상 이동 속도',value:taxi,unit:'m/s',min:.2,max:15,step:.1,note:'도면의 길 따라',
      onChange:v=>redraw('taxi_speed_mps',v),title:'FATO와 주기장 사이 지상 이동 속도, 거리는 버티포트마다 도면에서'},
    {key:'turnaround',group:'주기장',kind:'stand',label:'턴어라운드',value:Math.round(t.turnaround_s/6)/10,unit:'분',min:0,max:240,step:.5,seconds:t.turnaround_s,
      note:'하기, 충전, 탑승',onChange:v=>redraw('turnaround_s',Math.round(v*60)),title:'주기장에 들어와 다시 출발할 준비가 될 때까지'},
    {key:'taxi_out',group:'출발',kind:'ground',label:'지상 이동',fixed:`${taxi} m/s`,note:'같은 속도'},
    {key:'takeoff',group:'출발',kind:'takeoff',label:'이륙',value:t.takeoff_s,unit:'초',min:0,max:600,step:1,seconds:t.takeoff_s,note:'FATO 점유',
      onChange:v=>redraw('takeoff_s',v)},
    {key:'departure_separation',group:'출발',kind:'pad',label:'이륙 간격',value:t.departure_separation_s,unit:'초',min:5,max:1800,step:5,note:'다음 이륙까지',
      onChange:v=>redraw('departure_separation_s',v),title:'같은 FATO에서 다음 이륙까지의 최소 간격'},
    {key:'departure',group:'출발',kind:'air',label:'출항 경로',fixed:`${t.terminal_mps} m/s`,note:'입항 경로와 같은 속도'},
  ]});
  const slot=(node,name)=>{node.dataset.slot=name;return node;};
  // One rectangle, as VertiSim's: the turn across the top, then three columns whose cards end on one line.
  s.operatePane.replaceChildren(slot(flow,'flow'),
    slot(s.card('운항 계획',s.seg(DEMAND,mode,changeMode,'수요 입력 방식'),target,
      s.field('운영 시작',timeInput(s,t.start_minutes,'운영 시작',v=>update('start_minutes',v))),
      tip(s.field('운영 종료',timeInput(s,t.end_minutes,'운영 종료',v=>update('end_minutes',v),{end:true})),
        '출발 마감 시각, 이미 출발한 편의 착륙은 마감 후에도 집계')),'plan'),
    slot(fleetEditor(s,refresh),'fleet'),
    slot(s.card('항로 분리',s.field('순항 고도층',s.dropdown([1,2,3,4].map(n=>({id:String(n),label:n===1?'1개 (공용 회랑)':`${n}개 층`})),String(layers),
      v=>{update('altitude_layers',Number(v));refresh();},'순항 고도층 수')),
      layers>1?s.field('층간 높이',s.numberInput(t.layer_spacing_m??120,{min:30,max:1000,step:10,label:'층간 높이',onChange:v=>update('layer_spacing_m',v)}),'m'):null,
      num('link_separation_m','항로 종간 간격','m',50,50000,50)),'separation'),
    ...(mode==='schedule'?[]:[slot(disclosure(s,'hours',['시간대별 출발 분포','운영 시간 안의 가중치 합으로 출발 수요를 나눔'],'24시간',hours),'hours'),
      slot(disclosure(s,'weights',['버티포트별 수요 비중','기본 비중 1, 0이면 자동 수요에서 제외'],`${s.network.vertiports.length}곳`,weights),'weights')]),
    slot(disclosure(s,'timing','기체와 집계 기준','속도, 좌석, 정시',
      ...(!t.fleet?[num('cruise_mps','순항 속도','m/s',5,150,.1),num('seats','기본 좌석','석',1,30)]:[]),
      s.field('탑승률',s.numberInput(Math.round(t.load_factor*100),{min:0,max:100,step:1,label:'탑승률',onChange:v=>update('load_factor',v/100)}),'%'),
      num('on_time_s','정시 기준','초',0,3600,30),s.field('수요 생성 시드',whole(s,t.seed,'수요 생성 시드',0,2147483647,v=>update('seed',v)))),'other'),
    slot(s.h('div',{class:'rs-pane-actions'},s.button('기존 형식으로 내려받기',{icon:'download',onclick:()=>void s.exportExisting()})),'actions'));
}
