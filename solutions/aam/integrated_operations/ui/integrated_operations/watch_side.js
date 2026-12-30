// The one panel of the monitored day, 운항: how the day stands, its aircraft, its timetable, and in their place the
// aircraft or the vertiport that was chosen, on the map or here. Whoever holds the day gives the values
// (operations_watch.js); nothing here keeps a clock.
import {buildElement,updateReadout,updateAttribute} from '../../../../../platform/web/dom_builder.js';
import {PHONE,button,empty,searchField,sidePanel} from '../../../../../platform/web/design_system/parts.js';
import {clockText,totalsAt} from './watch_day.js';
import {departureBoard,flightProgress,matchingFlights} from './watch_schedule.js';
import {hourlyDepartures} from './day_strip.js';
import {phaseWord} from './watch_words.js';
import {AircraftCard} from './aircraft_card.js';
import {PortBoard,flightRow} from './port_board.js';
import {landingAt,lateMinutes} from './watch_delay.js';
export {landingAt} from './watch_delay.js';

const PAGE=40;
// The stages of a flight as the overview counts them.
const STAGES=[['ground',['gate_out','gate_in'],'지상 이동','Taxi'],['up',['takeoff','climb'],'이륙, 순항 전환','Takeoff, to cruise'],
  ['cruise',['cruise'],'순항','Cruise'],['hold',['hold'],'공중 대기','Holding'],['down',['descent','landing'],'착륙 전환, 착륙','To landing, landing']];
export const minutesLeft=(flight,time)=>Math.max(1,Math.ceil((landingAt(flight)-time)/60));

export class WatchSide{
  // onOpen(on), onAircraft(id), onPort(id), onBack(), onView(name); follow(on), cockpit(), folds: see AircraftCard.
  constructor({document,stage,english=false,open=true,onOpen=()=>{},onAircraft=()=>{},onPort=()=>{},onBack=()=>{},onView=()=>{},
    follow=()=>{},cockpit=()=>{},folds=[]}){
    const say=this.say=(ko,en)=>english?en:ko;
    Object.assign(this,{document,english,onAircraft,onPort,view:'now',tab:'now',stamps:{}});
    const el=this.el=(tag,props,...children)=>buildElement(document,tag,props,...children);
    this.panel=sidePanel(document,stage,{id:'watch-panel',title:say('운항','Traffic'),value:'now',open,
      tabs:[{id:'now',label:say('현황','Overview')},{id:'fleet',label:say('기체','Aircraft')},{id:'plan',label:say('시간표','Timetable')}],
      onTab:id=>{this.tab=id;this.lateFirst=false;this.show(id);onView(id);},onToggle:on=>onOpen(on)});
    this.panel.root.setAttribute('data-map-cover','');
    // The way back stands where the name of the panel stands, and says that name.
    this.back=button(document,{label:say('기체 목록','Aircraft list'),icon:'back',kind:'bare',title:say('목록으로','Back to the lists'),press:()=>{this.show(this.tab);onBack();}});
    this.back.classList.add('ops-back');this.back.hidden=true;this.panel.head.prepend(this.back);
    this.pages={now:this.buildNow(),fleet:this.buildFleet(),plan:this.buildPlan()};
    this.card=new AircraftCard(document,{say,onFollow:follow,onCockpit:cockpit,onPort,onAircraft,folds});this.pages.card=this.card.root;
    this.board=new PortBoard(document,{say,onAircraft});this.pages.board=this.board.root;
    this.panel.body.append(...Object.values(this.pages));
    this.show('now');
  }
  get isOpen(){return this.panel.isOpen;}
  open(){this.panel.open();}
  close(){this.panel.close();}
  toggle(){this.panel.toggle();}
  // now, fleet, plan: the lists; card, board: what was chosen.
  show(view){
    const chosen=view==='card'||view==='board',{panel}=this;
    if(this.view==='card'&&view!=='card')this.card.close();
    if(this.view!==view)panel.body.scrollTop=0;
    this.view=view;updateAttribute(panel.root,'data-view',view);
    for(const [name,page] of Object.entries(this.pages))page.hidden=name!==view;
    panel.tabs.root.parentElement.hidden=chosen;this.back.hidden=!chosen;
    panel.head.querySelector('.adt-panel__title').hidden=chosen;
    if(!chosen)panel.tabs.set(view);
    this.paintedAt=-Infinity;
  }

  // ---- 현황
  buildNow(){
    const {el,say,document}=this,number=(label,unit)=>{
      const value=el('span',{text:'–'});
      return {value,root:el('div',{class:'adt-num'},el('span',{class:'adt-num__label',text:label}),el('b',{},value,el('small',{text:unit})))};
    };
    this.numbers={departed:number(say('출발','Departed'),say('편','')),arrived:number(say('도착','Arrived'),say('편','')),
      late:number(say('지연','Late'),say('편',''))};
    // Those late now, first in the list of aircraft.
    const late=this.numbers.late,box=el('button',{type:'button',class:'adt-num ops-late',onclick:()=>{this.lateFirst=true;this.query.set('');this.tab='fleet';this.show('fleet');this.repaint?.();}},...late.root.childNodes);
    late.root=box;
    this.stages=STAGES.map(([id,,ko,en])=>{
      const value=el('b'),bar=el('i');
      return {id,value,bar,root:el('div',{class:'ops-bar','data-stage':id},el('span',{text:say(ko,en)}),el('span',{class:'ops-bar__track'},bar),value)};
    });
    this.flying=el('span');this.hourRead=el('span');this.hours=el('div',{class:'ops-hours',role:'img'});this.busiest=el('div',{class:'ops-bars'});
    this.hours.addEventListener('pointermove',event=>{const hour=event.target.closest?.('[data-hour]')?.dataset.hour;if(hour!==undefined)this.readHour(Number(hour));});
    this.hours.addEventListener('pointerleave',()=>this.readHour(null));
    return el('div',{class:'ops-page'},
      el('div',{class:'ops-readings'},...Object.values(this.numbers).map(item=>item.root)),
      el('section',{},el('h3',{text:say('운항 중인 기체','Aircraft under way')},this.flying),el('div',{class:'ops-bars'},...this.stages.map(item=>item.root))),
      el('section',{},el('h3',{text:say('시간대별 출발','Departures by hour')},this.hourRead),this.hours),
      el('section',{},el('h3',{text:say('운항이 많은 버티포트','Busiest vertiports')},el('span',{text:say('출발, 도착','Departures, arrivals')})),this.busiest));
  }
  paintNow({area,time,rows}){
    const {say}=this,totals=totalsAt(area,time);
    const late=rows.filter(row=>lateMinutes(row.flight)).length;
    updateAttribute(this.numbers.late.root,'data-level',late?'caution':'');
    updateReadout(this.numbers.departed.value,totals.departures.toLocaleString('en-US'));
    updateReadout(this.numbers.arrived.value,totals.arrivals.toLocaleString('en-US'));
    updateReadout(this.numbers.late.value,String(late));
    const counts=STAGES.map(([,phases])=>rows.filter(row=>phases.includes(row.phase)).length),most=Math.max(1,...counts);
    updateReadout(this.flying,rows.length+say('대',''));
    this.stages.forEach((item,index)=>{updateReadout(item.value,String(counts[index]));item.bar.style.setProperty('--share',Math.round(100*counts[index]/most)+'%');});
    // The hours of the day: what was planned stands behind what has left.
    if(this.stamps.hours!==area){
      this.stamps.hours=area;
      const planned=new Map();
      for(const {scheduled} of area.flights)if(Number.isFinite(scheduled))planned.set(Math.floor(scheduled/3600),(planned.get(Math.floor(scheduled/3600))??0)+1);
      const flown=hourlyDepartures(area.flights),first=Math.min(...planned.keys()),last=Math.max(...planned.keys(),...flown.keys());
      const top=Math.max(1,...planned.values(),...flown.values());
      this.byHour=Array.from({length:Math.max(0,last-first+1)},(_,i)=>({hour:first+i,planned:planned.get(first+i)??0,flown:0}));
      this.hours.replaceChildren(...this.byHour.map(({hour,planned:n})=>this.el('span',{'data-hour':hour,style:`--plan:${Math.round(100*n/top)}%`},this.el('i'),
        hour%3===0?this.el('small',{text:String(hour%24).padStart(2,'0')}):null)));
      this.top=top;this.hours.setAttribute('aria-label',say('시간대별 출발 편수','Departures by hour'));
    }
    const left=new Map();
    for(const {departure} of area.flights)if(departure<=time)left.set(Math.floor(departure/3600),(left.get(Math.floor(departure/3600))??0)+1);
    this.byHour.forEach((item,index)=>{
      item.flown=left.get(item.hour)??0;
      const node=this.hours.children[index],share=Math.round(100*item.flown/this.top)+'%';
      if(node.share!==share){node.share=share;node.firstElementChild.style.height=share;}
    });
    this.nowHour=Math.floor(time/3600);if(this.pointed==null)this.readHour(null);
    const ports=totals.ports.slice(0,6),stamp=ports.join('|');
    if(this.stamps.ports!==stamp){
      this.stamps.ports=stamp;
      this.busiest.replaceChildren(...(ports.length?ports.map(([id,count])=>{
        const bar=this.el('i');bar.style.setProperty('--share',Math.round(100*count/ports[0][1])+'%');
        return this.el('button',{type:'button',class:'ops-bar','data-port':id,onclick:()=>this.onPort(id)},this.el('span',{text:area.ports[id].name}),
          this.el('span',{class:'ops-bar__track'},bar),this.el('b',{text:String(count)}));
      }):[empty(this.document,say('첫 출발 전','Before the first departure'))]));
    }
  }
  readHour(hour){
    this.pointed=hour;
    const at=hour??this.nowHour,item=this.byHour?.find(row=>row.hour===at);
    for(const node of this.hours.children)updateAttribute(node,'data-on',String(Number(node.dataset.hour)===at));
    updateReadout(this.hourRead,item?String(at%24).padStart(2,'0')+this.say('시 ',':00 ')+(item.flown&&item.flown<item.planned?item.flown+' / ':'')+Math.max(item.planned,item.flown)+this.say('편',''):'');
  }

  // ---- 기체
  buildFleet(){
    this.query=searchField(this.document,{label:this.say('편명, 기체, 버티포트','Flight, aircraft, vertiport'),onInput:()=>{this.paintedAt=-Infinity;this.repaint?.();}});
    this.fleetList=this.el('div',{class:'ops-list'});
    return this.el('div',{class:'ops-page'},this.query.root,this.fleetList);
  }
  paintFleet({area,time,rows,parked,chosen,whyLate=()=>''}){
    const words=this.query.value.trim().toLowerCase(),{english}=this,route=f=>area.ports[f.origin]?.name+' → '+area.ports[f.destination]?.name;
    const list=rows.concat(parked).filter(({flight:f})=>area.ports[f.destination]&&(!words||[f.aircraft,f.id,route(f)].join(' ').toLowerCase().includes(words)))
      .sort((a,b)=>(this.lateFirst?lateMinutes(b.flight)*(b.phase!=='parked')-lateMinutes(a.flight)*(a.phase!=='parked'):0)||Number(a.phase==='parked')-Number(b.phase==='parked')||Number(a.ground)-Number(b.ground)||a.flight.aircraft.localeCompare(b.flight.aircraft));
    const ends=list.map(row=>row.phase==='parked'?(Number.isFinite(row.battery)?Math.round(row.battery)+'%':''):
      this.lateFirst&&lateMinutes(row.flight)?this.say('지연 ','Late ')+lateMinutes(row.flight)+this.say('분',' min'):row.phase==='gate_in'?'':minutesLeft(row.flight,time)+this.say('분',' min'));
    // Among the late ones each says what was planned and why it is not so.
    const whys=list.map(row=>this.lateFirst&&row.phase!=='parked'?whyLate(row.flight):'');
    // Updating a neighbour must not replace the button between pointerdown
    // and click. Keep just the rows in this list, including their note nodes.
    const root=this.fleetList,previous=this.fleetRows??new Map(),next=new Map();
    if(!list.length){
      if(previous.size||!root.firstChild)root.replaceChildren(empty(this.document,this.say('해당 기체 없음','No such aircraft')));
      this.fleetRows=next;return;
    }
    if(!previous.size&&root.firstChild)root.replaceChildren();
    const held=this.document.activeElement?.closest?.('.ops-row');
    list.forEach((row,index)=>{
      const f=row.flight,parkedNow=row.phase==='parked',key=f.aircraft+'/'+f.id;
      const meta=parkedNow?area.ports[f.destination].name+(f.stand?', '+f.stand:''):route(f);
      const tone=row.phase==='hold'||this.lateFirst&&!parkedNow&&lateMinutes(f)?'caution':parkedNow?'idle':'';
      const stamp=[row.phase,row.chargeState,whys[index],meta,tone,english].join('|');
      let entry=previous.get(key);
      if(entry?.stamp!==stamp){
        const fresh=flightRow(this.document,{id:f.aircraft,aircraft:f.aircraft,title:parkedNow?f.aircraft:f.id,
          meta,status:phaseWord(row.phase,english,row.chargeState),tone,note:ends[index]||' ',why:whys[index]},id=>this.onAircraft(id));
        const node=entry?.node??fresh;
        if(node!==fresh)node.replaceChildren(...fresh.children);
        entry={node,stamp,note:node.querySelector('.ops-row__end').querySelector('b')};
      }else updateReadout(entry.note,ends[index]);
      updateAttribute(entry.node,'aria-pressed',String(f.aircraft===chosen));
      next.set(key,entry);
    });
    for(const [key,{node}] of previous)if(!next.has(key))node.remove();
    let index=0;
    for(const {node} of next.values()){
      const current=root.children[index++];
      if(current===node)continue;
      if(current)current.before(node);else root.append(node);
    }
    if(held&&held.isConnected&&held!==this.document.activeElement)held.focus({preventScroll:true});
    this.fleetRows=next;
  }

  // ---- 시간표
  buildPlan(){
    this.planQuery=searchField(this.document,{label:this.say('편명, 버티포트','Flight, vertiport'),onInput:()=>{this.planFrom=null;this.matches=null;this.stamps.plan='';this.paintedAt=-Infinity;this.repaint?.();}});
    this.planDay=this.el('span');this.planCount=this.el('span');
    this.earlier=button(this.document,{label:this.say('이전 편','Earlier flights'),icon:'up',kind:'bare',size:'s',press:()=>{
      const before=this.planList.scrollHeight;
      this.planFrom=Math.max(0,this.planStart()-PAGE);this.stamps.plan='';this.paintedAt=-Infinity;this.repaint?.();
      this.panel.body.scrollTop+=this.planList.scrollHeight-before;
    }});
    this.planList=this.el('div',{class:'ops-list'});this.planMore=PAGE;
    this.panel?.body.addEventListener('scroll',()=>{
      const {scrollTop,scrollHeight,clientHeight}=this.panel.body;
      if(this.view==='plan'&&scrollTop+clientHeight>scrollHeight-200&&this.planLeft>0){this.planMore+=PAGE;this.stamps.plan='';this.paintedAt=-Infinity;this.repaint?.();}
    },{passive:true});
    return this.el('div',{class:'ops-page'},this.planQuery.root,this.el('h3',{class:'ops-plan__day'},this.planDay,this.planCount),this.earlier,this.planList);
  }
  planStart(){return this.planFrom??this.planNow??0;}
  paintPlan({area,time,serviceDay,flying,ready=()=>null}){
    const {say}=this;
    if(this.planArea!==area){this.planArea=area;this.matches=null;}
    this.matches??=matchingFlights(area,{query:this.planQuery.value});
    const {rows:ahead,nextDay}=departureBoard(area,time,{},this.matches);
    this.planNow=ahead.length?this.matches.indexOf(ahead[0]):0;
    const from=this.planStart(),list=this.matches.slice(from,from+this.planMore+(this.planFrom===null?0:this.planNow-from));
    this.planLeft=this.matches.length-from-list.length;
    const date=new Date((serviceDay+Number(nextDay))*86400000).toISOString().slice(5,10).split('-').map(Number);
    updateReadout(this.planDay,(nextDay?say('다음 운항일 ','Next service day '):'')+(this.english?date.join('/'):date[0]+'월 '+date[1]+'일'));
    updateReadout(this.planCount,this.matches.length.toLocaleString('en-US')+say('편',' flights'));
    this.earlier.hidden=from<=0;
    const lines=list.map(f=>{
      const state=flightProgress(f,time,nextDay),aloft=flying.has(f.id),late=lateMinutes(f);
      const word={parked:say('주기장 도착','At stand'),landed:say('착륙','Landed'),departed:say('출발','Departed'),planned:say('예정','Planned'),unconfirmed:say('출발 대기','Waiting')}[state];
      return {f,state,aloft,aircraft:aloft?f.aircraft:nextDay?null:ready(f),word,note:late&&state!=='planned'?'+'+late+say('분',' min'):clockText(f.planned_landing,true)};
    });
    const stamp=from+'|'+lines.map(({f,state,aloft,aircraft})=>f.id+state+aloft+(aircraft??'')).join();
    if(this.stamps.plan===stamp)return;
    this.stamps.plan=stamp;
    const held=this.document.activeElement?.closest?.('.ops-row')?.dataset.id;
    this.planList.replaceChildren(...(lines.length?lines.map(({f,state,aircraft,word,note})=>flightRow(this.document,{id:f.id,aircraft,
      time:clockText(f.scheduled,true),title:area.ports[f.origin].name+' → '+area.ports[f.destination].name,meta:f.id,
      status:word,tone:state==='planned'?'idle':state==='unconfirmed'||note.startsWith('+')?'caution':'',note},id=>this.onAircraft(id))):
      [empty(this.document,say('해당 편 없음','No such flight'))]));
    if(held)[...this.planList.children].find(node=>node.dataset.id===held)?.focus({preventScroll:true});
  }

  // What stands in the panel now, at most a few times a second; `values` is only asked for when it is wanted.
  paint(now,values){
    if(!this.isOpen||now-(this.paintedAt??-Infinity)<(this.view==='card'?160:900))return;
    this.paintedAt=now;
    const all=values();
    if(!all)return;
    ({now:()=>this.paintNow(all),fleet:()=>this.paintFleet(all),plan:()=>this.paintPlan(all),card:()=>all.card&&this.card.set(all.card),
      board:()=>all.board&&this.board.set(all.board)})[this.view]?.();
  }
  destroy(){this.card.close();this.panel.destroy();}
}
// Open beside the map where both have room.
export const roomForPanel=window=>!window?.matchMedia?.(PHONE)?.matches&&(window?.innerWidth??1600)>=1100;
