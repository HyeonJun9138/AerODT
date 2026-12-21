import {buildElement,updateAttribute,updateReadout} from '../../../../../platform/web/dom_builder.js';
import {describePilotDecision,reportedArrivalOrder} from './pilot_decision.js';
import {clock,blockingArrival,arrivalRisk} from './psu_operations.js';
import {PsuNetwork} from './psu_network.js';
import {regionOf} from '../route_studio/region.js';

const filters=[['all','운항 전체'],['air','공중 대기'],['ground','지상 대기'],['approach','접근·착륙'],['alert','주의']];
const groundPhase=new Set(['gate_out','gate_in','parked','charge']);
const duration=seconds=>seconds<60?Math.floor(seconds)+'초':Math.floor(seconds/60)+'분 '+Math.floor(seconds%60)+'초';
const valid=n=>Number.isFinite(n)&&n>=0;
const keyOf=r=>JSON.stringify([r.aircraft_id,r.flight_id??null]);

// Join only the current flight. An early landing reservation must not move a
// taxi queue from the departure deck to the destination, or duplicate a track.
function describeTrack(track,arrival){
  const state={...arrival,...track},air=!groundPhase.has(state.phase);
  const decision=describePilotDecision({state,clearance:arrival});
  const instruction=state.instruction??{},resuming=state.phase==='hold_return';
  let port=arrival?.vertiport??track.destination;
  if(state.phase==='gate_out'||state.phase==='parked')port=track.origin??(track===arrival?null:track.vertiport);
  else if(!air)port=track.destination??track.vertiport??arrival?.vertiport;
  const wait=decision.waiting?(air?'air':'ground'):null;
  const forecast=air?arrival?.arrival_forecast:null;
  const risk=arrivalRisk(forecast);
  const conflict=air&&!resuming&&['yield','wait_clear','avoid_right'].includes(instruction.action);
  const refused=air&&!resuming&&arrival?.state==='refused';
  const alert=Boolean(risk||conflict||refused||state.pilot_failed||forecast?.group_warning);
  const approach=air&&!wait&&!refused&&(resuming||state.phase==='landing'||['approach','land'].includes(instruction.clearance));
  const tag=state.pilot_failed?'실행 오류':refused&&!wait?'허가 보류':decision.title;
  const reason=(refused||decision.source==='운항 단계')&&!resuming&&!conflict&&air&&arrival?.reason
    ?arrival.reason:decision.reason;
  const elapsed=wait==='air'&&state.engine!=='kinematic-rehearsal'?state.hold_seconds:
    wait==='ground'&&instruction.action==='ground_wait'?(instruction.wait_seconds??(state.carrier_pending?state.carrier_wait_s:null)):null;
  const priority=state.pilot_failed||risk?0:alert?1:wait==='air'?2:wait==='ground'?3:approach?4:5;
  const tone=alert?'alert':wait??(approach?'approach':'all');
  return {...state,arrival,port,air,wait,approach,alert,risk,tone,priority,reason,elapsed,decision,forecast,
    title:tag,key:keyOf(state),order:reportedArrivalOrder(state,arrival)};
}

export function regionStatus(data,environment){
  const arrivals=new Map(),rows=[],ports=new Map();
  for(const a of data?.arrivals??[])if(a.released_s==null)arrivals.set(keyOf(a),a);
  for(const t of data?.traffic??[]){
    const key=keyOf(t);
    rows.push(describeTrack(t,arrivals.get(key)));
    arrivals.delete(key);
  }
  for(const a of arrivals.values())rows.push(describeTrack(a,a));
  rows.sort((a,b)=>a.priority-b.priority||(b.elapsed??0)-(a.elapsed??0)
    ||(a.arrival?.cleared_s??Infinity)-(b.arrival?.cleared_s??Infinity)
    ||String(a.aircraft_id).localeCompare(String(b.aircraft_id)));
  function port(id){
    if(!ports.has(id))ports.set(id,{id,name:data?.facilities?.[id]??id,air:0,ground:0,wait:0,active:0});
    return ports.get(id);
  }
  for(const site of environment?.vertiports??[]){
    const p=port(site.id),group=(site.group??site.definition?.group??site.region??'').trim();
    const region=regionOf(group);
    p.name=site.name||site.id;
    p.area=region==='서울권'?'수도권':region==='울산권'?'울산':group;
  }
  for(const deck of data?.vertiports??[])port(deck.vertiport_id).deck=deck;
  for(const row of rows){
    if(!row.port)continue;
    const p=port(row.port);p.active++;
    if(row.wait){p[row.wait]++;p.wait++;}
  }
  const ordered=[...ports.values()].sort((a,b)=>b.wait-a.wait||b.air-a.air||b.active-a.active
    ||a.name.localeCompare(b.name,'ko'));
  const areas=new Map(),fallback=ordered.some(p=>p.area)?'미분류':'전체 권역';
  function area(name){
    if(!areas.has(name))areas.set(name,{name,rows:[],ports:[],wait:0,byId:ports});
    return areas.get(name);
  }
  for(const p of ordered)area(p.area||fallback).ports.push(p);
  for(const row of rows){
    const group=area(ports.get(row.port)?.area||fallback);
    group.rows.push(row);
    if(row.wait)group.wait++;
  }
  return {rows,ports:ordered,byId:ports,areas};
}

// The approach table belongs to the receiving port, whereas a departing
// aircraft still waiting on the ground belongs to its origin on the chart.
export function regionalArrivals(data,area){
  if(!data||!area)return data;
  const ids=new Set(area.ports.map(p=>p.id));
  const arrivals=(data.arrivals??[]).filter(a=>ids.has(a.vertiport));
  const vertiports=(data.vertiports??[]).filter(p=>ids.has(p.vertiport_id));
  if(!Array.isArray(data.traffic))return {...data,arrivals,vertiports};
  const byId=new Map(area.ports.map(p=>[p.id,p]));
  return {...data,arrivals,vertiports:vertiports.map(deck=>({...deck,holding:byId.get(deck.vertiport_id).air}))};
}

const matches=(r,id)=>id==='all'||r.wait===id||(id==='alert'&&r.alert)||(id==='approach'&&r.approach);

export class PsuMonitor {
  constructor({document,onFocus,onDetail,onDeck}){
    Object.assign(this,{document,onFocus,onDetail,onDeck});
    this.reset();
    const e=(...args)=>buildElement(document,...args);
    const button=(text,onclick,props={})=>e('button',{type:'button',text,onclick,...props});
    this.el=e;this.button=button;
    this.filters=filters.map(([id,text])=>{
      const control=button('',()=>{this.filter=this.filter===id?'all':id;this.clearSelection();this.paint();},
        {'data-tone':id,'aria-pressed':'false',title:id==='alert'?
          '분리 대응, 허가 보류, 잔량 경고 또는 실행 오류가 있는 기체입니다. 대기 기체도 포함됩니다.':text+' 보기'});
      const value=e('strong',{text:'—'});
      control.append(e('span',{text}),value);
      return {id,control,value};
    });
    this.scope=e('select',{'aria-label':'권역도 버티포트 선택',onchange:()=>this.choosePort(this.scope.value)});
    this.openPort=button('일정 보기',()=>this.onDeck(this.portId));
    this.context=e('span',{class:'psu-port-info'});
    this.network=new PsuNetwork(document,id=>this.choosePort(id===this.portId?'':id),key=>{
      this.choose(key);
      if(this.selected&&this.toList.clientWidth)this.jump(true);
    });
    this.toList=button('목록 ↓',()=>this.jump(true),{class:'psu-jump','aria-label':'기체 목록으로'});
    this.toMap=button('권역도 ↑',()=>this.jump(false),{class:'psu-jump','aria-label':'권역도로'});
    this.hotspots=e('div',{class:'psu-hotspots'});
    this.count=e('span',{class:'psu-list-count'});
    this.search=e('input',{type:'search',placeholder:'기체·편명·버티포트 검색','aria-label':'권역 기체 검색',
      oninput:()=>{this.clearSelection();this.paint();}});
    this.list=e('div',{class:'psu-track-list','aria-label':'주의 및 대기 우선 운항 목록'});
    this.detail=e('div',{class:'psu-track-detail'});
    this.notice=e('div',{class:'psu-monitor-notice',role:'status'});
    this.node=e('div',{class:'psu-monitor',role:'tabpanel','aria-label':'권역 현황'},
      e('div',{class:'psu-counts',role:'group','aria-label':'운항 상태별 보기'},...this.filters.map(f=>f.control)),
      this.notice,
      e('div',{class:'psu-region'},
        e('section',{class:'psu-region-chart','aria-label':'버티포트별 운항 현황'},
          e('div',{class:'psu-region-head'},this.scope,this.context,this.openPort,this.toList),
          this.network.node,
          e('div',{class:'psu-map-key'},e('strong',{text:'대기 대수'}),
            e('span',{'data-tone':'air',text:'공중'}),e('span',{'data-tone':'ground',text:'지상'}),
            e('span',{'data-tone':'approach',text:'접근'}),e('span',{'data-tone':'alert',text:'주의'})),
          this.hotspots),
        e('section',{class:'psu-region-list','aria-label':'운항 기체'},
          e('div',{class:'psu-region-head'},e('strong',{text:'주의·대기 우선'}),this.count,this.toMap),
          this.search,this.detail,this.list)));
  }
  jump(list){
    const top=this.node.querySelector('.psu-region-list').getBoundingClientRect().top;
    this.node.scrollTop=list?this.node.scrollTop+top-this.node.getBoundingClientRect().top:0;
    (list?this.toMap:this.toList).focus({preventScroll:true});
  }
  reset(){
    this.filter='all';this.portId='';this.selected=null;
    if(this.node){this.node.scrollTop=0;this.list.scrollTop=0;}
    if(this.search)this.search.value='';
    this.network?.fit();this.ended=false;
  }
  clearSelection(){
    this.selected=null;this.ended=false;this.list.scrollTop=0;
  }
  choosePort(id){
    this.portId=id;this.filter='all';this.search.value='';this.clearSelection();this.paint();
  }
  choose(key){
    this.selected=this.selected===key?null:key;this.ended=false;this.paint();
  }
  update(data,environment,stale,status){
    this.data=data;this.environment=environment;this.stale=stale;
    this.status=status;
    if(this.portId&&!status.ports.some(p=>p.id===this.portId))this.reset();
    if(this.selected&&!this.status.rows.some(row=>row.key===this.selected)){
      this.selected=null;this.ended=true;
    }
    this.paint();
  }
  name(id){return this.status.byId.get(id)?.name??id??'미지정';}
  paint(){
    const {ports,rows,byId}=this.status,e=this.el,scoped=byId.get(this.portId);
    const subset=this.portId?rows.filter(r=>r.port===this.portId):rows;
    const selected=rows.find(r=>r.key===this.selected);
    const query=this.search.value?.trim().toLowerCase();
    const filtered=subset.filter(row=>matches(row,this.filter)&&(!query||
      [row.aircraft_id,row.flight_id,row.port,this.name(row.port)].join(' ').toLowerCase().includes(query)));
    for(const {id,control,value} of this.filters){
      const n=subset.filter(row=>matches(row,id)).length;
      updateReadout(value,this.data?n:'—');updateAttribute(control,'aria-pressed',String(this.filter===id));
      updateAttribute(control,'data-empty',String(!this.data||!n));
    }
    const names=ports.map(p=>[p.id,p.name]).sort((a,b)=>a[1].localeCompare(b[1],'ko'));
    const menuKey=JSON.stringify(names);
    if(menuKey!==this.menuKey){
      this.menuKey=menuKey;
      this.scope.replaceChildren(e('option',{text:'전체 버티포트',value:''}),
        ...names.map(([value,text])=>e('option',{value,text:text+' · '+value})));
    }
    this.scope.value=this.portId;
    this.openPort.hidden=!scoped;
    const shown=ports.map(p=>({...p,wait:0,air:0,ground:0}));
    const visible=new Map(shown.map(p=>[p.id,p]));
    for(const row of filtered){
      const p=visible.get(row.port);
      if(p&&row.wait){p.wait++;p[row.wait]++;}
    }
    const waiting=shown.filter(p=>p.wait).sort((a,b)=>b.wait-a.wait);
    this.context.textContent=scoped?'공중 '+scoped.air+' · 지상 '+scoped.ground:
      ports.length+'곳'+(this.data?' 중 '+waiting.length+'곳 대기':'');
    const notes=[];
    if(this.stale)notes.push(this.data?'수신 지연 · 마지막 확인 상태':'수신 지연 · 재연결 중');
    else if(!this.data)notes.push('운항 자료가 들어오면 대기 현황을 표시합니다.');
    if(this.data&&!Array.isArray(this.data.traffic))notes.push('접근 접수편만 표시 · 전체 지상 대기 미집계');
    if(this.filter==='alert')notes.push('분리 대응, 허가 보류, 잔량 경고 또는 실행 오류가 있는 기체입니다. 대기와 겹칠 수 있습니다.');
    if(this.ended)notes.push('선택한 운항이 관측 목록에서 빠졌습니다.');
    updateReadout(this.notice,notes.join('  /  '));this.notice.hidden=!notes.length;
    this.node.setAttribute('data-stale',String(this.stale));
    this.network.update(this.environment,shown,filtered,this.portId,selected);
    const featured=scoped?[scoped]:waiting.slice(0,3);
    this.hotspots.hidden=!featured.length;
    const hotKey=JSON.stringify([this.portId,featured.map(p=>[p.id,p.name,p.air,p.ground,p.deck?.pads_busy?.length,p.deck?.standing])]);
    if(hotKey!==this.hotKey){
      this.hotKey=hotKey;
      if(scoped)this.hotspots.replaceChildren(this.button('전체 버티포트',()=>this.choosePort('')),
        e('span',{text:'주기 '+(scoped.deck?.standing??'—')+'대 · FATO 예약 '+(scoped.deck?.pads_busy?.length??'—')+'건'}));
      else this.hotspots.replaceChildren(...featured.map(p=>{
        const b=this.button('',()=>this.choosePort(p.id));
        b.append(e('strong',{text:p.name}),e('span',{text:'공중 '+p.air+' · 지상 '+p.ground}));return b;
      }));
    }
    updateReadout(this.count,this.data?filtered.length+'대':'—');
    updateReadout(this.toList,this.data?'목록 '+filtered.length+' ↓':'목록 ↓');
    this.paintList(filtered);
    this.paintDetail(selected);
  }
  paintList(filtered){
    // Keep focused buttons and scroll position across ticks. Reorder only
    // when priority changes, never rebuild the whole list for a clock update.
    const e=this.el,next=new Map(),buttons=[];
    for(const row of filtered){
      let item=this.items?.get(row.key);
      if(!item){
        const key=row.key;
        const button=this.button('',()=>this.choose(key),{class:'psu-track'});
        item={button,id:e('strong'),state:e('b'),place:e('span'),wait:e('span'),reason:e('small')};
        button.append(item.id,item.state,item.place,item.wait,item.reason);
      }
      updateAttribute(item.button,'aria-pressed',String(this.selected===row.key));
      updateAttribute(item.button,'data-tone',row.tone);
      updateReadout(item.id,row.aircraft_id);
      updateReadout(item.state,row.title);
      updateReadout(item.place,this.name(row.port)+(row.air&&row.arrival?.fato?' · '+row.arrival.fato:''));
      updateReadout(item.wait,valid(row.elapsed)?'누적 '+duration(row.elapsed):
        row.order?'예상 '+row.order+'번째':row.flight_id??'');
      const line=row.risk||row.forecast?.group_warning||(row.reason!=='상세 사유 미제공'?row.reason:'');
      updateReadout(item.reason,line);item.button.title=line;
      next.set(row.key,item);buttons.push(item.button);
    }
    this.items=next;
    if(!buttons.length){
      this.list.replaceChildren(e('p',{class:'psu-list-empty',text:!this.data?'운항 자료 수신 대기':
        !this.status.rows.length?'현재 운항 중인 기체가 없습니다.':'조건에 맞는 기체가 없습니다.'}));
    }else if(buttons.length!==this.list.children.length||buttons.some((b,i)=>this.list.children[i]!==b)){
      const top=this.list.scrollTop,focused=this.list.getRootNode?.().activeElement;
      this.list.replaceChildren(...buttons);this.list.scrollTop=top;
      if(buttons.includes(focused))focused.focus({preventScroll:true});
    }
  }
  paintDetail(row){
    const e=this.el,detail=this.detail;
    detail.hidden=!row;
    if(!row){detail.replaceChildren();this.detailKey=null;return;}
    const forecast=row.forecast,i=row.instruction??{};
    const blocker=row.wait==='air'&&row.arrival?blockingArrival(row.arrival,this.data.arrivals):null;
    const lines=[];
    if(row.risk||forecast?.group_warning)lines.push(row.risk||forecast.group_warning);
    for(const field of row.decision.fields){
      if(['traffic_id','blocked_by','hold','ground_wait','arrival_order'].includes(field.key))
        lines.push(field.label+' '+field.value);
    }
    if(blocker&&i.traffic_id!==blocker.aircraft_id)lines.push('앞 슬롯 분리 대기 '+blocker.aircraft_id);
    if(row.wait==='ground'&&row.carrier_pending&&valid(row.carrier_wait_s))lines.push('장비 대기 '+duration(row.carrier_wait_s));
    if(i.action==='departure_wait'&&valid(i.ready_s))lines.push('출발 예정 '+clock(i.ready_s));
    if(i.action==='departure_wait'&&Array.isArray(i.blocked_by)&&i.blocked_by.length)lines.push('선행 기체 '+i.blocked_by.join(', '));
    if(valid(forecast?.expected_wait_s))lines.push('예상 추가 대기 '+duration(forecast.expected_wait_s));
    if(valid(forecast?.touchdown_soc_pct))lines.push('예상 접지 잔량 '+forecast.touchdown_soc_pct.toFixed(1)+'%');
    if(row.air&&valid(row.arrival?.cleared_s))lines.push('착륙 슬롯 '+clock(row.arrival.cleared_s));
    if(!row.air&&i.action==='departure_wait'&&valid(i.entry_s))lines.push('진입 예정 '+clock(i.entry_s));
    if(row.air&&row.wait&&i.holding_slot!=null)lines.push('대기 위치 '+i.holding_slot);
    const route=row.origin&&row.destination?this.name(row.origin)+' → '+this.name(row.destination):this.name(row.port);
    const key=JSON.stringify([row.key,row.title,row.reason,route,lines,this.stale,row.arrival?.vertiport]);
    if(key===this.detailKey)return;
    this.detailKey=key;
    const focus=detail.getRootNode?.().activeElement?.getAttribute('data-psu-action');
    const action=(label,id,callback)=>this.button(label,callback,{'data-psu-action':id});
    const track=action('지도 추적','track',()=>this.onFocus(row));track.disabled=this.stale;
    detail.replaceChildren(e('div',{class:'psu-detail-title'},e('strong',{text:row.aircraft_id+' · '+row.title}),
      action('닫기','close',()=>{this.choose(row.key);this.items.get(row.key)?.button.focus?.();})),
      e('div',{text:[row.flight_id,route].filter(Boolean).join(' · ')}),
      e('p',{text:row.reason}),e('div',{class:'psu-detail-values'},...lines.map(text=>e('span',{text}))),
      e('div',{class:'psu-detail-actions'},track,
        row.air&&row.arrival?action('접근 상세','arrival',()=>this.onDetail(row.arrival)):null,
        row.port?action('오늘 일정','day',()=>this.onDeck(row.port)):null));
    if(focus)detail.querySelector('[data-psu-action='+focus+']')?.focus?.({preventScroll:true});
  }
  destroy(){this.network.destroy();}
}
