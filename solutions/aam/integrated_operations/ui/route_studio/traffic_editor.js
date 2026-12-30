// 교통, step 2 of the route page: how much is flown, with which aircraft, how an aircraft turns at a vertiport, and how far
// apart they fly. Rows of the page's one panel (design_page.js).
// Editors read the current study at change time. Updating one allocation or OD row must preserve the other rows, including
// fields introduced by the server.
import {turnaroundFlow} from '../vertiport_studio/turnaround_flow.js';
import {button} from '../../../../../platform/web/design_system/parts.js';
const DEMAND=[['flights','편수'],['passengers','여객'],['schedule','직접 편성']];
const PAGE_SIZE=6;
const hhmm=value=>{
  const second=Math.round(value*60),parts=[Math.floor(second/3600)%24,Math.floor(second/60)%60];
  if(second%60)parts.push(second%60);
  return parts.map(v=>String(v).padStart(2,'0')).join(':');
};
const portName=p=>`${p.name} (${p.id})`;

function timeInput(s,value,label,onChange,{end=false,precise=false}={}){
  const input=s.h('input',{type:'time',class:'adt-input rs-time',value:hhmm(value),'aria-label':label,step:precise?1:60});
  input.onchange=()=>{
    if(!input.value){input.value=hhmm(value);return;}
    const [h,m,sec=0]=input.value.split(':').map(Number),v=h*60+m+sec/60;
    onChange(end&&v===0?1440:v);
  };
  return input;
}

// Search matches the complete collection. Only the selected page creates
// DOM controls, including for a study with thousands of scheduled departures.
export function pagedRows(s,key,label,rows,searchText,render,{size=PAGE_SIZE}={}){
  const h=s.h.bind(s);s.trafficPages??=new Map();
  if(!s.trafficPages.has(key))s.trafficPages.set(key,{page:0,query:''});
  const state=s.trafficPages.get(key);
  const body=h('div',{class:'rs-page-rows'}),count=h('span',{class:'rs-page-count','aria-live':'polite'});
  const search=h('input',{type:'search',class:'adt-input rs-search',value:state.query,placeholder:label,'aria-label':label});
  const turn=(icon,text,by)=>button(s.document,{label:text,icon,kind:'bare',size:'s',iconOnly:true,press:()=>{state.page+=by;paint();}});
  const prev=turn('back','이전 쪽',-1),next=turn('forward','다음 쪽',1);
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
  const many=rows.length>size||state.query;
  return h('div',{class:'rs-paged'},many?search:null,body,many?h('div',{class:'rs-pagination'},count,prev,next):null);
}

const replaceAt=(rows,index,patch)=>rows.map((row,i)=>i===index?{...row,...patch}:row);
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
// A whole number that may be left empty (자동).
const countRow=(s,label,value,min,max,unit,change,aria=label)=>s.row(label,s.numberBox({label:aria,value,min,max,unit,blank:'자동',onChange:n=>change(n==null?undefined:Math.round(n))}));
const small=(s,icon,label,press)=>button(s.document,{label,icon,kind:'bare',size:'s',iconOnly:true,press});

function scheduleEditor(s,refresh){
  const h=s.h.bind(s),rows=s.traffic.schedule??[],ports=s.network.vertiports;
  const names=new Map(ports.map(p=>[p.id,p.name])),name=id=>names.get(id)??id,choices=ports.map(p=>({id:p.id,label:p.name}));
  const items=pagedRows(s,'schedule','출발지와 도착지 찾기',rows,r=>[r.origin,name(r.origin),r.destination,name(r.destination),hhmm(r.departure_minutes)].join(' '),(r,i)=>{
    const change=patch=>s.setTraffic({schedule:replaceAt(s.traffic.schedule,i,patch)}),n=i+1;
    const port=(key,label)=>s.pickRow(label,names.has(r[key])?choices:[{id:r[key],label:r[key]},...choices],r[key],id=>{change({[key]:id});refresh();});
    return h('div',{class:'rs-edit-row'},h('div',{class:'rs-edit-row__head'},h('b',{text:`${name(r.origin)} → ${name(r.destination)}`}),
      small(s,'trash',`${n}번째 운항 삭제`,()=>{s.setTraffic({schedule:s.traffic.schedule.filter((_,index)=>index!==i)});refresh();})),
      port('origin','출발'),port('destination','도착'),s.row('출발 시각',timeInput(s,r.departure_minutes,`${n}번째 출발 시각`,v=>change({departure_minutes:v}),{precise:true})),
      countRow(s,'편수',r.count,1,20000,'편',v=>change({count:v}),`${n}번째 편수`),countRow(s,'여객',r.passengers,0,600000,'명',v=>change({passengers:v}),`${n}번째 여객`));
  });
  const add=button(s.document,{label:'운항 추가',icon:'plus',size:'s',kind:'soft',press:()=>{
    const row={origin:ports[0].id,destination:ports[1].id,departure_minutes:s.traffic.start_minutes,count:1};
    const next=[...(s.traffic.schedule??[]),row];s.setTraffic({schedule:next});addedPage(s,'schedule',next.length);refresh();
  }});
  add.disabled=ports.length<2||rows.length>=20000;if(ports.length<2)add.title='버티포트 2곳부터';
  return h('div',{class:'rs-schedule-editor'},items,add);
}
function fleetPart(s,refresh){
  const h=s.h.bind(s),t=s.traffic,ports=s.network.vertiports,types=t.fleet;
  const switcher=s.segRow('배치',[['auto','자동'],['custom','직접 편성']],Array.isArray(types)?'custom':'auto',id=>{
    if(id==='custom'&&types==null){s.setTraffic({fleet:s.customFleet??[newType(s)]});refresh();}
    if(id==='auto'&&types!=null){s.customFleet=s.traffic.fleet;s.setTraffic({fleet:null});refresh();}
  });
  if(types==null){
    // The start of the day under the automatic rule (route_fleet.py): half of each vertiport's stands, at least one.
    const parked=ports.reduce((sum,p)=>sum+Math.max(1,Math.floor(p.stands/2)),0),stands=ports.reduce((sum,p)=>sum+p.stands,0);
    return s.part('운용 기체',null,switcher,s.row('처음 주기한 기체',h('b',{text:`${parked}대, 주기장 ${stands}곳`}),'버티포트마다 주기장의 절반'));
  }
  const cards=types.map((type,i)=>{
    const update=patch=>s.setTraffic({fleet:replaceAt(s.traffic.fleet,i,patch)}),again=patch=>{update(patch);refresh();};
    const allocated=Object.values(type.initial??{}).reduce((a,b)=>a+b,0),gone=Object.keys(type.initial??{}).filter(id=>!ports.some(p=>p.id===id));
    const place=(id,count)=>{const initial={...s.traffic.fleet[i].initial};if(count)initial[id]=count;else delete initial[id];again({initial});};
    const name=h('input',{type:'text',class:'tf-row__name',value:type.name,maxLength:60,'aria-label':`${type.name} 이름`,onchange:()=>{const text=name.value.trim();if(text)again({name:text});else name.value=type.name;}});
    return h('div',{class:'rs-edit-row'},h('div',{class:'rs-edit-row__head tf-row'},name,types.length>1?small(s,'trash',`${type.name} 삭제`,()=>{s.setTraffic({fleet:s.traffic.fleet.filter((_,index)=>index!==i)});refresh();}):null),
      s.numberRow({label:'대수',value:type.count,min:1,max:256,unit:'대',onChange:count=>again({count:Math.round(count)})}),
      s.numberRow({label:'좌석',value:type.seats,min:1,max:30,unit:'석',onChange:seats=>update({seats:Math.round(seats)})}),
      s.numberRow({label:'순항 속도',value:type.cruise_mps,min:5,max:150,step:.1,unit:'m/s',onChange:cruise_mps=>update({cruise_mps})}),
      s.fold('allocation-'+type.id,'처음 주기할 곳',`${allocated} / ${type.count}대`,[pagedRows(s,'initial-'+type.id,'버티포트 찾기',ports,portName,
        p=>s.numberRow({label:p.name,value:type.initial?.[p.id]??0,min:0,max:Math.min(p.stands,type.count),unit:'대',onChange:count=>place(p.id,Math.round(count))})),
        ...gone.map(id=>button(s.document,{label:`${id} 배정 해제`,size:'s',kind:'soft',press:()=>place(id,0)}))]));
  });
  const add=button(s.document,{label:'기종 추가',icon:'plus',size:'s',kind:'soft',press:()=>{s.setTraffic({fleet:[...s.traffic.fleet,newType(s)]});refresh();}});
  add.disabled=types.length>=32;
  return s.part('운용 기체',null,switcher,...cards,add);
}

export function trafficParts(s){
  const t={...s.options.traffic,...s.traffic},mode=t.demand_mode??'flights',h=s.h.bind(s),refresh=()=>s.renderOperate();
  const update=(key,value)=>s.setTraffic({[key]:value}),redraw=(key,value)=>{update(key,value);refresh();};
  const num=(key,label,unit,min,max,step=1,tip)=>s.numberRow({label,value:t[key],min,max,step,unit,tip,onChange:v=>update(key,v)});
  const profile=t.hourly_weights??s.options.hourly_departure_pct,top=Math.max(...profile,1e-9);
  const hours=h('div',{class:'rs-hours'},...profile.map((w,i)=>h('label',{style:`--part:${Math.min(1,w/top)}`},h('span',{text:String(i).padStart(2,'0')}),h('input',{type:'number',min:0,max:100000,step:'any',value:String(Math.round(w*100)/100),
    'aria-label':`${i}시 비중`,onchange:event=>{
      const value=Number(event.target.value);if(!Number.isFinite(value)||value<0){event.target.value=String(Math.round(w*100)/100);return;}
      const weights=[...(s.traffic.hourly_weights??profile)];weights[i]=value;redraw('hourly_weights',weights);
    }}))));
  const weights=pagedRows(s,'weights','버티포트 찾기',s.network.vertiports,portName,p=>s.numberRow({label:p.name,value:t.weights?.[p.id]??1,min:0,max:1000,step:.1,
    onChange:value=>update('weights',{...s.traffic.weights,[p.id]:value})}));
  const target=mode==='flights'?s.numberRow({label:'하루 운항',value:t.daily_flights,min:1,max:20000,unit:'편',onChange:v=>update('daily_flights',Math.round(v))})
    :mode==='passengers'?s.numberRow({label:'하루 여객',value:t.daily_passengers??1920,min:0,max:600000,unit:'명',onChange:v=>update('daily_passengers',Math.round(v))}):scheduleEditor(s,refresh);
  const layers=t.altitude_layers??1,taxi=t.taxi_speed_mps??1.5;
  // What an aircraft does at a vertiport, in the order it happens: the speed of the paths in and out, the pad times and
  // spacing, the taxi and the turnaround, and how long an arrival may wait for a pad.
  const flow=turnaroundFlow(s,{title:'버티포트에서',items:[
    {key:'approach',group:'도착',kind:'air',label:'입항과 출항 속도',value:t.terminal_mps,unit:'m/s',min:3,max:150,step:.1,onChange:v=>redraw('terminal_mps',v),tip:'FATO로 들어오고 나가는 경로의 비행 속도'},
    {key:'hold',group:'도착',kind:'wait',label:'최대 공중 대기',value:Math.round(t.max_hold_s/6)/10,unit:'분',min:0,max:240,onChange:v=>redraw('max_hold_s',Math.round(v*60)),tip:'넘으면 미운항'},
    {key:'management',group:'도착',kind:'wait',label:'도착이 몰리면',choice:s.options.arrival_management,value:t.arrival_management,onChange:v=>redraw('arrival_management',v)},
    {key:'landing',group:'도착',kind:'landing',label:'착륙',value:t.landing_s,unit:'초',min:0,max:600,seconds:t.landing_s,onChange:v=>redraw('landing_s',v),tip:'FATO 점유'},
    {key:'arrival_separation',group:'도착',kind:'pad',label:'착륙 간격',value:t.arrival_separation_s,unit:'초',min:5,max:1800,step:5,onChange:v=>redraw('arrival_separation_s',v),tip:'같은 FATO의 다음 착륙까지'},
    {key:'taxi_in',group:'도착',kind:'ground',label:'지상 이동 속도',value:taxi,unit:'m/s',min:.2,max:15,step:.1,onChange:v=>redraw('taxi_speed_mps',v),tip:'거리는 버티포트마다 도면에서'},
    {key:'turnaround',group:'주기장',kind:'stand',label:'턴어라운드',value:Math.round(t.turnaround_s/6)/10,unit:'분',min:0,max:240,step:.5,seconds:t.turnaround_s,
      onChange:v=>redraw('turnaround_s',Math.round(v*60)),tip:'승객 내림, 충전, 탑승'},
    {key:'takeoff',group:'출발',kind:'takeoff',label:'이륙',value:t.takeoff_s,unit:'초',min:0,max:600,seconds:t.takeoff_s,onChange:v=>redraw('takeoff_s',v),tip:'FATO 점유'},
    {key:'departure_separation',group:'출발',kind:'pad',label:'이륙 간격',value:t.departure_separation_s,unit:'초',min:5,max:1800,step:5,onChange:v=>redraw('departure_separation_s',v),tip:'같은 FATO의 다음 이륙까지'},
  ]});
  return [
    s.part('운항 계획',null,s.segRow('정하는 것',DEMAND,mode,id=>redraw('demand_mode',id)),target,
      s.row('운영 시작',timeInput(s,t.start_minutes,'운영 시작',v=>update('start_minutes',v))),
      s.row('운영 종료',timeInput(s,t.end_minutes,'운영 종료',v=>update('end_minutes',v),{end:true}),'출발 마감 시각')),
    fleetPart(s,refresh),flow,
    s.part('항로 간격',null,s.pickRow('순항 고도층',[1,2,3,4].map(n=>({id:String(n),label:`${n}층`})),String(layers),v=>redraw('altitude_layers',Number(v))),
      layers>1?s.numberRow({label:'층 사이 높이',value:t.layer_spacing_m??120,min:30,max:1000,step:10,unit:'m',onChange:v=>update('layer_spacing_m',v)}):null,
      num('link_separation_m','앞뒤 기체 간격','m',50,50000,50)),
    ...(mode==='schedule'?[]:[s.fold('hours','시간대별 출발 비중','24시간',[hours]),s.fold('weights','버티포트별 비중',`${s.network.vertiports.length}곳`,[weights])]),
    s.fold('timing','기체와 집계',null,[...(!t.fleet?[num('cruise_mps','순항 속도','m/s',5,150,.1),num('seats','좌석','석',1,30)]:[]),
      s.slideRow({label:'탑승률',value:Math.round(t.load_factor*100),min:0,max:100,step:1,unit:'%',onChange:v=>update('load_factor',v/100)}),num('on_time_s','정시 기준','초',0,3600,30)]),
    s.fold('advanced','고급',null,[s.numberRow({label:'난수 번호',value:t.seed,min:0,max:2147483647,tip:'같은 번호면 같은 수요',onChange:v=>update('seed',Math.round(v))}),
      button(s.document,{label:'새 번호',icon:'rotate_right',size:'s',kind:'soft',press:()=>redraw('seed',Math.floor(Math.random()*1e6))})])];
}
