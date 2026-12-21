import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {ScheduleGantt} from './schedule_gantt.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';

const PAGE_SIZE = 20;
const openReviews = new WeakMap();
export function closeScheduleReview(document) {openReviews.get(document)?.close();}
const count = value => Number(value ?? 0).toLocaleString('ko-KR');
const hourOf = seconds => Number.isFinite(seconds) ? Math.floor(seconds / 3600) : null;
const hourText = hour => (hour >= 24 ? `+${Math.floor(hour / 24)}일 ` : '') + `${String(hour % 24).padStart(2,'0')}시`;
const clock = seconds => {
  if (!Number.isFinite(seconds)) return '미정';
  const hour = hourOf(seconds);
  return hourText(hour).replace('시', ':') + String(Math.floor(seconds / 60) % 60).padStart(2,'0');
};

// Each flight contributes two port events, which can fall in different hours
// or on different days. The flight table still contains just one row per flight.
export function scheduleMovements(flights, {port = '', hour = '', direction = ''} = {}) {
  const rows = [], hours = new Map();
  let departures = 0, arrivals = 0;
  for (const flight of flights) {
    const departure = direction !== 'arrival' && (!port || port === flight.origin_vertiport_id);
    const arrival = direction !== 'departure' && (!port || port === flight.destination_vertiport_id);
    const depHour = hourOf(flight.off_block_s), arrHour = hourOf(flight.touchdown_s);
    const matches = [];
    for (const [kind, included, at, seconds] of [
      ['departure', departure, depHour, flight.off_block_s], ['arrival', arrival, arrHour, flight.touchdown_s],
    ]) {
      if (!included || at === null) continue;
      if (!hours.has(at)) hours.set(at, {hour:at, departure:0, arrival:0});
      hours.get(at)[kind]++;
      if (hour !== '' && Number(hour) !== at) continue;
      matches.push(seconds);
      if (kind === 'departure') departures++;
      else arrivals++;
    }
    // Retain an explicitly unresolved arrival on the unfiltered port board.
    if (matches.length || arrival && arrHour === null && hour === '')
      rows.push({flight, time:matches.length ? Math.min(...matches) : Infinity});
  }
  rows.sort((a,b) => a.time-b.time || String(a.flight.flight_plan_id).localeCompare(String(b.flight.flight_plan_id)));
  return {rows:rows.map(row=>row.flight),departures,arrivals,hours:[...hours.values()].sort((a,b)=>a.hour-b.hour)};
}

function demandMatches(row, {port,hour,direction}) {
  return (hour === '' || (row.service_hour ?? row.hour) === Number(hour))
    && (!port || (direction !== 'arrival' && row.from === port) || (direction !== 'departure' && row.to === port));
}

// The plan's passenger counts cover requests with a route during operating
// hours. They are independent of the port and hour filters in the tables.
function dayAllocation(summary) {
  const eligible=summary?.demand_passengers, assigned=summary?.carried_passengers;
  const unassigned=summary?.unserved_passengers;
  const valid=n=>Number.isSafeInteger(n)&&n>=0;
  if(![eligible,assigned,unassigned].every(valid)||!eligible||assigned+unassigned!==eligible)return null;
  const total=summary.demand_mode==='window'?summary.operating_window_demand_passengers:summary.full_day_demand_passengers;
  const outside=summary.out_of_window_demand_passengers;
  const lost=summary.network_lost_demand_passengers;
  const complete=[total,outside,lost].every(valid)&&total===outside+lost+eligible;
  const percent=100*assigned/eligible;
  const rate=percent>0&&percent<.1?'<0.1%':percent>99.9&&percent<100?'>99.9%':`${Number(percent.toFixed(1))}%`;
  return {eligible,assigned,rate,...(complete?{total,outside,lost}:{})};
}

// The generated day, shown the way it is read: the whole fleet as a Gantt
// chart first, the flight table and the demand table behind it. Everything the
// simulation needs was worked out before this opens, so the one primary button
// puts the day on the decks and hands over to the operation console.
export class ScheduleReview {
  constructor({document = globalThis.document} = {}) {this.document = document;}
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}
  open(review, actions = {}) {
    openReviews.get(this.document)?.close({quiet:true});
    openReviews.set(this.document,this);
    this.review = review;
    this.models = new Map((review.summary?.by_aircraft_model??[]).map(m=>[m.asset_id,m]));
    this.activeModels = [...this.models.values()].filter(m=>m.flights).length;
    this.allocation = dayAllocation(review.summary);
    this.actions = actions;
    this.filters = {port:'',hour:'',direction:''};
    this.tab = 'gantt'; this.page = 0; this.detail = ''; this.busy = false; this.message = ''; this.unservedOnly=false;
    this.picked = null;this.query='';this.scrollPosition=null;this.locatePick=false;this.closedDetail=null;this.lastTab=null;
    this.sort={flights:null,demand:null};this.analysisOpen=false;
    const hours=new Set((review.demand??[]).map(r=>r.service_hour??r.hour));
    for(const f of review.flights){hours.add(hourOf(f.off_block_s));hours.add(hourOf(f.touchdown_s));}
    this.hours=[...hours].filter(Number.isFinite).sort((a,b)=>a-b);
    this.ports = new Map([...(actions.records ?? []).map(p=>[p.id,p.name]),...Object.entries(review.vertiports??{})]);
    const appearing = new Set(Object.keys(review.vertiports??{}));
    for (const f of review.flights) {
      for (const [id,name] of [[f.origin_vertiport_id,f.origin_vertiport_name],[f.destination_vertiport_id,f.destination_vertiport_name]]) {
        appearing.add(id);
        if (name) this.ports.set(id,name);
      }
    }
    for (const row of [...(review.demand ?? []),...(review.blocked_routes ?? [])]) {
      appearing.add(row.from); appearing.add(row.to);
    }
    this.portIds = [...appearing].filter(Boolean).sort((a,b)=>this.portName(a).localeCompare(this.portName(b),'ko'));
    this.opener = this.document.activeElement;
    const h = this.el.bind(this);
    this.gantt = new ScheduleGantt({document:this.document,portName:id=>this.portName(id),modelLabel:f=>this.modelLabel(f),
      onSelect:flight=>{this.picked=flight;this.drawPicked();}});
    this.gantt.build();
    this.ganttKey = null;
    this.basis = this.scheduleBasis();
    this.root = h('section',{class:'schedule-review',id:'schedule-review',role:'dialog',tabindex:'-1',
      'aria-label':'운항 시간표',onkeydown:event=>{
        if (event.key === 'Escape') {event.stopPropagation();this.close();}
      }});
    this.document.body.append(this.root);
    // No window manager holds this window, so it says its own opening and closing the way
    // theirs are said (shell/sound): heard when the viewer has just asked for it, and never on
    // top of a sound just made. A schedule just generated was heard finished a moment before
    // (demand_panel.js), so its window opens with nothing more. The view tabs are a segment
    // and sound as one; the chart, its bars and the zoom make no sound.
    soundCue('ui.open',{reason:'window'},this.document);
    this.draw();
    this.root.focus?.();
    return this.root;
  }
  // `quiet`: put away to make room for the next one, which is not a window closing.
  close({quiet = false} = {}) {
    if (!this.root) return;
    if (!quiet) soundCue('ui.close',{reason:'window'},this.document);
    this.gantt?.destroy(); this.gantt = null;
    this.root.remove(); this.root = null;this.basis=null;this.content=null;this.pickedNode=null;this.resetButton=null;
    openReviews.delete(this.document);
    if (this.opener?.isConnected) this.opener.focus();
  }
  portName(id) {return this.ports.get(id) || id;}
  select(label,id,key,options) {
    const h = this.el.bind(this);
    const input = h('select',{id,class:'adt-select adt-select--s','aria-label':label,onchange:event=>{
      this.setFilter(key,event.target.value,id);
    }},...options.map(([value,name])=>h('option',{value,text:name})));
    input.value = this.filters[key];
    return input;
  }
  // The whole day, beside the title: what was asked of the fleet and what it carries.
  totals() {
    const h=this.el.bind(this), summary=this.review.summary ?? {};
    const figure=(label,value,unit)=>Number.isFinite(value)?h('div',{'data-alert':label==='미배정'&&value>0?'true':undefined},h('dt',{text:label}),h('dd',{text:`${count(value)}${unit}`})):null;
    return h('dl',{class:'sr-totals'},
      figure('비행',summary.flights ?? this.review.flights.length,'편'),
      figure('운항 기체',summary.used_aircraft ?? new Set(this.review.flights.map(f=>f.aircraft_id)).size,
        this.models.size?`대 / ${this.activeModels}종`:'대'),
      figure('탑승',summary.carried_passengers,'명'),
      figure('미배정',summary.unserved_passengers,'명'),
      figure('좌석 탑승률',summary.seat_load_pct,'%'));
  }
  // These are whole-schedule numbers, independent of table filters and of
  // subsequent edits. Older reviews may have no capacity calculation.
  scheduleBasis(){
    const h=this.el.bind(this), s=this.review.summary??{}, c=s.capacity;
    if(!c || ![c.reference_passengers,c.percent,c.target_passengers].every(Number.isFinite))return null;
    const {setup,saveSetup}=this.actions;
    const fact=(label,value,unit='')=>Number.isFinite(value)
      ?h('div',{},h('dt',{text:label}),h('dd',{text:count(value)+unit})):null;
    const planning=s.planning_parameters??setup?.request?.planning;
    const fleet=setup?.fleet?.filter(r=>r.aircraft>0);
    const criteria=h('dl',{class:'sr-criteria'},
      fact('버티포트',s.vertiports,'곳'),fact('선택 구간',s.pairs,'쌍'),
      fact('배치 기체',s.aircraft,'대'),
      fact('최대 탑승 시 비행편',c.reference_flights,'편'),
      fact('같은 이착륙 지점 사용 간격',planning?.fato_headway_s,'초'),
      fact('다음 비행 전 추가 대기',planning?.turnaround_recovery_s,'초'),
      Number.isFinite(s.seed)?h('div',{},h('dt',{text:'배정 번호'}),h('dd',{text:String(s.seed)})):null);
    return h('details',{class:'sr-basis'},
      h('summary',{},this.icon('sliders'),h('strong',{text:'스케줄링 기준'}),
        h('span',{class:'sr-basis-math'},
          h('span',{text:`예상 최대 ${count(c.reference_passengers)}명`}),
          h('span',{text:`× ${c.percent}%`}),this.icon('forward'),
          h('b',{text:`목표 ${count(c.target_passengers)}명`})),
        this.icon('down')),
      h('div',{class:'sr-basis-body'},criteria,
        fleet?.length?h('ul',{class:'sr-placements','aria-label':'버티포트별 기체 배치'},
          ...fleet.map(r=>h('li',{},h('span',{text:r.name}),h('strong',{text:`${count(r.aircraft)}대 · ${count(r.seats)}석`})))):null,
        saveSetup?h('button',{type:'button',class:'adt-btn adt-btn--s',id:'schedule-save-setup',
          title:'설정 저장 (JSON)',onclick:saveSetup},this.icon('download'),h('span',{text:'조건 저장'})):null));
  }
  allocationSummary() {
    if (!this.allocation) return null;
    const h=this.el.bind(this), {total,outside,lost,eligible,assigned,rate}=this.allocation;
    const stat=(label,n)=>h('div',{},h('dt',{text:label}),h('dd',{text:`${count(n)}명`}));
    const capacity=this.review.summary?.capacity;
    const rateLabel=capacity?'수요 대비 배정률':'하루 배정률';
    return h('section',{class:'sr-allocation','aria-label':'하루 전체 배정 기준'},
      h('dl',{},
        capacity?stat('예상 최대',capacity.reference_passengers):null,
        Number.isFinite(capacity?.percent)?h('div',{},h('dt',{text:'설정 수요'}),h('dd',{text:capacity.percent+'%'})):null,
        total!==undefined?stat(this.review.summary?.demand_mode==='window'?'운항 시간 내 승객':'하루 수요',total):null,
        outside?stat('운항 시간 외',outside):null,
        lost?stat('연결 항로 없음',lost):null,
        stat(capacity?'예상 수요':'배정 대상',eligible),
        capacity?stat('탑승 배정',assigned):null),
      h('div',{class:'sr-rate'},
        h('span',{text:rateLabel}),h('strong',{text:rate}),
        h('progress',{max:eligible,value:assigned,'aria-label':rateLabel})));
  }
  optimization(){
    const h=this.el.bind(this),plan=this.review.summary?.optimization;
    if(!plan)return null;
    const method=name=>name==='shortest'?'짧은 구간 우선':'수요가 많은 구간 우선';
    const counts=plan.reservations, passengers=plan.objective==='passengers';
    const last=this.review.flights.reduce((time,f)=>Number.isFinite(f.in_block_s)?Math.max(time,f.in_block_s):time,-1);
    return h('details',{class:'sr-compare',id:'schedule-optimization'},
      h('summary',{},h('span',{text:passengers?'탑승 인원 우선':'운항 편수 우선'}),h('strong',{text:method(plan.method)})),
      h('p',{class:'sr-note',text:passengers?
        '같은 수요로 탑승 인원, 운항 가능한 편수, 출발 지연 순으로 비교했습니다.':
        '같은 수요로 운항 가능한 편수, 탑승 인원, 출발 지연 순으로 비교했습니다.'}),
      last>=0?h('p',{class:'sr-note',text:`마지막 주기장 도착 예정 ${clock(last)}. 실제 도착은 관제와 지상 대기에 따라 달라질 수 있습니다.`}):null,
      ...plan.trials.map(t=>h('div',{class:'sr-trial'},h('span',{text:method(t.method)}),
        h('strong',{text:`${count(t.passengers)}명`}),h('span',{text:`${count(t.flights)}편`}))),
      h('p',{class:'sr-note',text:'선택한 시간표의 자원별 예약 건수'}),
      ...[['taxi','유도로'],['junction','지상 교차점'],
           ...('carrier' in counts?[['carrier','운반차 배차']]:[]),
           ...('charger' in counts?[['charger','재출발 전 충전기 연결']]:[]),
           ['fato','이착륙장'],['air','항로 구간'],
          ['waypoint','경유점'],['crossing','항로 교차점'],['arrival_entry','최종 진입점']].map(([id,label])=>
        h('div',{class:'sr-trial'},h('span',{text:label}),h('strong',{text:count(counts[id]??0)}))));
  }
  fleetReport(){
    if(!this.models.size)return null;
    const h=this.el.bind(this),models=[...this.models.values()];
    const carried=models.reduce((n,m)=>n+(m.carrier_flights??0),0);
    const limited=Object.entries(this.review.summary.range_limited_aircraft??{})
      .map(([port,n])=>this.portName(port)+' '+count(n)+'대');
    return h('details',{class:'sr-compare',id:'schedule-models'},
      h('summary',{},h('span',{text:'기종별 운항과 지상 이동'}),h('strong',{text:this.activeModels+'종 운항'})),
      h('p',{class:'sr-note',text:`하루 전체 기준입니다. ${count(carried)}편은 출발과 도착 때 KADA 운반차를 이용합니다.`}),
      limited.length?h('p',{class:'sr-note',
        text:limited.join(', ')+': 완전 충전해도 승객 1명을 태우고 도착 시 예비 잔량을 확보할 수 있는 노선이 없어 배정하지 않았습니다.'}):null,
      ...models.map(m=>h('div',{class:'sr-trial sr-model-count'},
        h('span',{},h('span',{text:m.name}),h('small',{text:`${m.seats}인승, 배치 ${m.aircraft}대 중 ${m.used_aircraft}대 운항`})),
        h('strong',{text:`${count(m.flights)}편`}),h('span',{text:`${count(m.passengers)}명`}))),
      models.some(m=>m.asset_id.startsWith('nasa_')||m.asset_id==='x_57')?
        h('p',{class:'sr-note',text:'NASA 기준기와 가상 VTOL X-57은 시뮬레이터에 연결된 대표 동역학 모델을 씁니다.'}):null);
  }
  modelLabel(f){
    const name=this.models.get(f.aircraft_asset_id)?.name;
    return name&&f.ground_mode==='carrier'?name+' (KADA)':name;
  }
  trialComparison(){
    const h=this.el.bind(this),s=this.review.summary??{};
    const tests=s.capacity?.trials??s.distribution_trials;
    if(!tests?.length)return null;
    const method=name=>name==='reciprocal'?'왕복 묶음':'시간대별 비중';
    const selected=s.capacity?'예상 탑승 인원 비교':'수요 배정 방식 비교';
    return h('details',{class:'sr-compare',id:'schedule-trial-comparison'},
      h('summary',{},h('span',{text:selected}),s.od_timing?h('strong',{text:method(s.od_timing)}):null),
      h('p',{class:'sr-note',text:s.capacity?
        '시험용 후보를 늘려 같은 조건에서 배정합니다. 후보 수는 실제 이용객 수요에 포함하지 않습니다.':
        s.optimization?'구간별 하루 총인원과 시간대별 총인원을 유지한 두 편성안을 비교했습니다.':
          '같은 구간별 하루 총인원과 시간대별 총인원으로 두 시간표를 만들고, 더 많이 태운 안을 선택합니다.'}),
      ...tests.map(t=>h('div',{class:'sr-trial'},
        s.capacity?h('span',{},h('span',{text:'시험 후보'}),` ${count(t.offered)}명`):h('span',{text:method(t.method)}),
        h('strong',{text:`${count(t.passengers)}명`}),h('span',{text:`${count(t.flights)}편`}))));
  }
  // The hour selector is also a small chart. Its rows keep their scale
  // while the operator inspects a particular hour in the main table.
  hourChart(rows,passengers){
    const h=this.el.bind(this), capacity=passengers&&!this.filters.port&&this.review.summary?.capacity;
    const max=Math.max(1,...rows.map(r=>Math.max(r.left??0,r.right??0)));
    const column=(label,kind)=>h('span',{class:kind,text:label});
    const bar=(n,kind)=>{
      const track=h('i',{class:kind});
      track.style.width=100*n/max+'%';
      return track;
    };
    const heading=passengers?'시간대별 승객':'시간대별 운항';
    const chart=h('section',{class:'sr-timeplot',id:passengers?'schedule-passenger-hours':'schedule-flight-hours'},
      h('h3',{},this.icon('chart'),h('span',{text:heading})),
      h('div',{class:'sr-hour-head'},column('시간대'),h('span',{}),
        column(passengers?(capacity?'목표':'수요'):'출발','sr-first'),
        column(passengers?'배정':'착륙','sr-second')));
    for(const {hour,left,right,reference} of rows){
      const id=(passengers?'sr-demand-':'sr-flights-')+hour, selected=this.filters.hour===String(hour);
      const text=hourText(hour);
      const tip=Number.isFinite(reference)?`${text}, 예상 최대 ${count(reference)}명`:undefined;
      chart.append(h('button',{type:'button',id,class:'sr-hour',title:tip,'aria-pressed':String(selected),
        'aria-label':passengers?`${text}, 수요 ${count(left)}명, 배정 ${count(right)}명`:
          `${text}, 출발 ${count(left)}편, 착륙 ${count(right)}편`,
        onclick:()=>this.setFilter('hour',selected?'':String(hour),id)},
        h('span',{text}),h('span',{class:'sr-bars','aria-hidden':'true'},bar(left,'sr-first'),bar(right,'sr-second')),
        column(count(left),'sr-first'),column(count(right),'sr-second')));
    }
    if(!rows.length)chart.append(h('p',{class:'sr-note',text:'시간대 정보 없음'}));
    return chart;
  }
  passengerHours(){
    const scope={...this.filters,hour:''};
    const capacity=!scope.port&&this.review.summary?.capacity;
    const groups=new Map();
    for(const r of this.review.demand??[]){
      if(!demandMatches(r,scope))continue;
      const hour=r.service_hour??r.hour;
      if(!Number.isFinite(hour))continue;
      const group=groups.get(hour)??{service_hour:hour,target:0,assigned:0};
      group.target+=r.passengers??0;
      group.assigned+=r.carried_passengers??0;
      groups.set(hour,group);
    }
    const rows=capacity?.hours??[...groups.values()].sort((a,b)=>a.service_hour-b.service_hour);
    return this.hourChart(rows.map(r=>({hour:r.service_hour,left:r.target,right:r.assigned,reference:r.reference})),true);
  }
  analysis(){
    const h=this.el.bind(this),s=this.review.summary??{};
    const choices=[this.fleetReport(),this.optimization(),this.trialComparison()].filter(Boolean);
    const series=s.capacity?.hours;
    if(!choices.length&&!Number.isFinite(s.scheduled_seats)&&!series?.length)return null;
    const note=this.filters.port?'선택한 버티포트의 출발 시간대별 집계입니다.':s.capacity?
      '전체 운항 기준입니다. 남은 배정 인원은 다음 시간대로 넘어갈 수 있습니다.':'전체 운항의 희망 출발 시간 기준입니다.';
    return h('details',{class:'sr-analysis',open:this.analysisOpen?'':undefined,
      ontoggle:e=>{
        if(!e.target.isConnected)return;
        const justOpened=e.target.open&&!this.analysisOpen;
        this.analysisOpen=e.target.open;
        if(justOpened)e.target.scrollIntoView({block:'nearest'});
      }},
      h('summary',{},this.icon('sliders'),h('span',{text:'배정 기준과 계산 결과'})),
      h('p',{class:'sr-note',text:note}),
      Number.isFinite(s.scheduled_seats)?h('p',{class:'sr-note',text:`편성 좌석 ${count(s.scheduled_seats)}석`}):null,
      series?.length?h('details',{class:'sr-compare'},h('summary',{text:'시간대별 예상 최대 인원'}),
        ...series.map(r=>h('div',{class:'sr-trial'},h('span',{text:hourText(r.service_hour)}),
          h('strong',{text:Number.isFinite(r.reference)?count(r.reference)+'명':'—'})))):null,
      ...choices);
  }
  icon(name,size=16) {return iconNode(this.document,name,{size});}
  setFilter(key,value,focusId) {
    this.filters[key]=value;
    this.invalidateSelection();
    this.draw(focusId);
    if(key==='hour' && this.tab==='gantt' && value==='')this.gantt?.fit();
  }
  invalidateSelection(){
    this.page=0;this.detail='';this.picked=null;this.ganttKey=null;this.scrollPosition=null;
    this.gantt?.select(null);
  }
  resetFilters(){
    this.filters={port:'',hour:'',direction:''};this.query='';this.unservedOnly=false;
    this.invalidateSelection();
    this.draw('schedule-review-port');
    if(this.tab==='gantt')this.gantt.fit();
  }
  showTab(id,focusId='schedule-tab-'+id){
    if(this.tab!==id){
      this.tab=id;
      this.page=0;
      this.detail=id==='flights'?this.picked?.flight_plan_id??'':'';
      this.locatePick=Boolean(this.picked);
    }
    this.draw(focusId);
  }
  searchField(){
    const h=this.el.bind(this);
    const label=this.models.size?'편명, 기체, 기종 검색':'편명 또는 기체 검색';
    const search=h('input',{type:'search',id:'schedule-search',placeholder:label,
      'aria-label':label,maxLength:80,autocomplete:'off'});
    search.value=this.query;
    const filter=()=>{
      if(search.value===this.query)return;
      this.query=search.value;
      this.invalidateSelection();
      // Keep the input (including an IME composition and the caret) mounted.
      this.drawBody();
      this.resetButton.disabled=!this.hasFilters();
    };
    search.oninput=e=>{if(!e.isComposing)filter();};
    search.oncompositionend=filter;
    search.onkeydown=e=>{
      if(e.key==='Escape'&&search.value&&!e.isComposing){e.preventDefault();e.stopPropagation();search.value='';filter();}
    };
    return h('label',{class:'sr-search'},this.icon('search',15),search);
  }
  hasFilters(){
    const {port,hour,direction}=this.filters;
    return Boolean(port||hour||direction||(this.tab==='demand'?this.unservedOnly:this.query));
  }
  toolbar() {
    const h=this.el.bind(this);
    const types=[['gantt','기체별 시간표','timeline'],['flights','비행편 목록','list'],['demand','승객 배정','people']];
    const tabs=h('div',{class:'sr-tabs',role:'tablist','aria-label':'시간표 보기'},
      ...types.map(([id,text,icon],i)=>h('button',{type:'button',id:'schedule-tab-'+id,role:'tab',
        'aria-selected':String(this.tab===id),'aria-controls':'schedule-content',tabindex:this.tab===id?'0':'-1',
        'data-sound':this.tab===id?'none':'ui.tab',onclick:()=>this.showTab(id),
        onkeydown:e=>{
          const next={ArrowRight:(i+1)%3,ArrowLeft:(i+2)%3,Home:0,End:2}[e.key];
          if(next===undefined)return;
          e.preventDefault();e.stopPropagation();this.showTab(types[next][0]);
        }},this.icon(icon),h('span',{text}),id==='demand'&&this.allocation?
          h('span',{class:'sr-tab-rate',text:this.allocation.rate}):null)));
    const clear=this.resetButton=h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s adt-icon-btn',
      id:'schedule-filters-reset',title:'필터 초기화','aria-label':'필터 초기화',onclick:()=>this.resetFilters()},this.icon('undo'));
    clear.disabled=!this.hasFilters();
    const direction=this.select('운항 구분','schedule-review-direction','direction',
      [['','출발 및 도착'],['departure','출발'],['arrival','도착']]);
    const demand=this.tab==='demand';
    if(demand&&!this.filters.port){
      direction.disabled=true;direction.value='';
      direction.title='버티포트를 선택하면 출발과 도착을 구분할 수 있습니다.';
    }
    return h('div',{class:'sr-toolbar'},tabs,
      h('div',{class:'sr-filters'},
        demand?null:this.searchField(),
        this.select('버티포트','schedule-review-port','port',[['','전체 버티포트'],...this.portIds.map(id=>[id,this.portName(id)])]),
        this.select('시간대','schedule-review-hour','hour',[['','모든 시간대'],...this.hours.map(n=>[String(n),hourText(n)])]),
        direction,clear));
  }
  flightMatches(){
    const query=this.query.trim().toLowerCase();
    const input=query?this.review.flights.filter(f=>
      [f.flight_plan_id,f.aircraft_id,f.aircraft_asset_id,this.modelLabel(f)].some(v=>String(v??'').toLowerCase().includes(query))):this.review.flights;
    return scheduleMovements(input,this.filters);
  }
  draw(focusId) {
    if (!this.root) return;
    const h=this.el.bind(this),review=this.review;
    const applied=Boolean(this.actions.applied), none=!review.flights.length;
    const primaryText=this.busy?(applied?'운항 모드 여는 중':'적용 중')
      :applied?'운항 모드 열기':this.actions.controlOpen?.()?'운항 상태 확인':'시뮬레이션에 적용';
    const buttons=h('footer',{},
      h('button',{type:'button',class:'adt-btn',id:'schedule-review-edit',onclick:()=>{this.close();this.actions.onEdit?.();}},this.icon('sliders'),h('span',{text:'생성 조건 수정'})),
      this.actions.fileUrl?h('a',{class:'adt-btn',id:'schedule-review-download',href:this.actions.fileUrl,download:''},this.icon('download'),h('span',{text:'시간표 CSV'})):null,
      this.message||none?h('p',{class:'sr-error',role:'alert',text:this.message||
        '배정된 비행이 없습니다. '+(review.summary?.empty_reason||'승객 배정에서 사유를 확인하세요.')}):null,
      h('button',{type:'button',id:'schedule-review-apply',class:'adt-btn adt-btn--primary sr-primary',
        disabled:this.busy||none?'':undefined,text:primaryText,onclick:()=>void this.apply()}));
    if(this.gantt?.root?.isConnected)this.keepChartPosition();
    const prior=this.content?.querySelector('.sr-aside');
    const chartScroll=prior?.querySelector('.sr-timeplot')?.scrollLeft??0, asideScroll=prior?.scrollTop??0;
    const s=review.summary;
    const times=Number.isFinite(s?.start_seconds)&&Number.isFinite(s?.end_seconds)
      ?clock(s.start_seconds)+' – '+clock(s.end_seconds):'';
    this.content=h('div',{id:'schedule-content',role:'tabpanel','aria-labelledby':'schedule-tab-'+this.tab});
    this.root.replaceChildren(h('header',{},
      h('div',{class:'sr-heading'},this.icon('calendar',21),h('div',{},h('h2',{text:'운항 시간표'}),times?h('small',{text:times}):null)),
      this.totals(),h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s adt-icon-btn',
        'aria-label':'시간표 닫기',title:'닫기',onclick:()=>this.close()},this.icon('close',18))),
      ...(this.basis?[this.basis]:[]),this.toolbar(),this.content,buttons);
    this.drawBody();
    const aside=this.content.querySelector('.sr-aside');
    if(aside&&prior&&this.lastTab===this.tab){
      aside.scrollTop=asideScroll;
      const chart=aside.querySelector('.sr-timeplot');
      if(chart)chart.scrollLeft=chartScroll;
    }
    this.lastTab=this.tab;
    const focus=focusId&&this.document.getElementById?.(focusId);
    focus?.focus?.({preventScroll:true});
    if(focus?.classList?.contains('sr-hour'))focus.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  keepChartPosition(){
    if(this.ganttKey)this.scrollPosition=[this.gantt.scroller.scrollLeft,this.gantt.scroller.scrollTop];
  }
  drawBody(){
    const chart=this.tab==='gantt',passengers=this.tab==='demand';
    const movements=passengers?null:this.flightMatches();
    const view=chart?this.ganttBody(movements):this.tableBody(movements);
    this.content.replaceChildren(view);
    if(chart&&this.gantt.model.flights){
      this.gantt.layout();
      if(this.scrollPosition){
        this.gantt.scroller.scrollLeft=this.scrollPosition[0];
        this.gantt.scroller.scrollTop=this.scrollPosition[1];
      }
      if(this.locatePick && this.picked)this.gantt.reveal(this.picked);
      else if(!this.scrollPosition&&this.filters.hour!=='')this.gantt.showHour(Number(this.filters.hour));
    }
    if(this.tab==='flights'&&this.locatePick){
      const row=this.document.getElementById?.('schedule-flight-'+(this.detail||this.closedDetail));
      const scroll=view.querySelector('.sr-table-scroll');
      if(row&&scroll)scroll.scrollTop+=row.getBoundingClientRect().top-scroll.getBoundingClientRect().top-56;
    }
    this.locatePick=false;
  }
  ganttBody(movements) {
    const h=this.el.bind(this), {port,direction,hour}=this.filters;
    const key=JSON.stringify([port,direction,hour,this.query]);
    if(this.ganttKey!==key){
      this.ganttKey=key;
      this.gantt.setData(this.review.flights,{port,direction,hour,matches:new Set(movements.rows)});
    }
    const model=this.gantt.model;
    const legend=port?h('ul',{class:'sr-legend','aria-label':'막대 색'},
      ...[['departure','출발'],['arrival','도착']].filter(([id])=>!direction||direction===id)
        .map(([id,text])=>h('li',{'data-role':id,text}))):null;
    const zoom=(id,label,icon,action)=>h('button',{type:'button',class:'adt-btn adt-btn--s',id:'schedule-gantt-'+id,
      'aria-label':label,title:label,onclick:action},icon?this.icon(icon,14):label);
    this.pickedNode=h('div',{class:'sr-picked','aria-live':'polite'});
    const body=h('div',{class:'sr-body sr-body--gantt'},
      model.flights?h('div',{class:'sr-chart-bar'},h('strong',{text:this.hasFilters()?
        `기체 ${count(model.aircraft)}대, 비행 ${count(model.flights)}편`:'첫 출발지별 기체'}),
        legend,h('span',{class:'sr-guide',text:'막대는 주기장 출발부터 도착까지입니다. 선택하면 상세 정보가 열립니다.'}),
        h('div',{class:'sr-zoom'},
          zoom('out','축소','minus',()=>this.gantt.zoom(1/1.5)),
          zoom('fit','전체 보기',null,()=>this.gantt.fit()),
          zoom('in','확대','plus',()=>this.gantt.zoom(1.5)))):null,
      model.flights?this.gantt.root:this.empty(this.review.flights.length?'조건에 맞는 편 없음':'편성된 비행 없음'),
      this.pickedNode);
    this.drawPicked();
    return body;
  }
  empty(text){
    return this.el('div',{class:'sr-empty',role:'status'},this.icon('search',22),this.el('strong',{text}),
      this.hasFilters()?this.el('button',{type:'button',class:'adt-btn adt-btn--s',text:'필터 초기화',
        onclick:()=>this.resetFilters()}):null);
  }
  // The flight chosen on the chart, under it: the same detail the table opens.
  drawPicked() {
    if (!this.pickedNode||this.tab!=='gantt') return;
    const h=this.el.bind(this), f=this.picked;
    this.pickedNode.hidden=!f;
    if (!f) {this.pickedNode.replaceChildren();return;}
    this.pickedNode.replaceChildren(
      h('header',{},h('strong',{text:`${f.flight_plan_id}, ${this.portName(f.origin_vertiport_id)} → ${this.portName(f.destination_vertiport_id)}`}),
        h('span',{class:'sr-craft',text:[f.aircraft_id,this.modelLabel(f)].filter(Boolean).join(' / ')||'—'}),
        h('button',{type:'button',class:'adt-btn adt-btn--s',id:'schedule-to-list',text:'목록에서 보기',
          onclick:()=>this.showTab('flights','schedule-flight-'+f.flight_plan_id)}),
        h('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s adt-icon-btn','aria-label':'선택 해제',title:'선택 해제',
          onclick:()=>this.gantt?.select(null)},this.icon('close'))),
      h('div',{class:'sr-journey'},
        ...[['주기장 출발',f.off_block_s],['이륙',f.lift_off_s],['착륙',f.touchdown_s],['주기장 도착',f.in_block_s]].map(([label,t])=>
          h('div',{},h('span',{text:label}),h('strong',{text:clock(t)}))),
        h('div',{},h('span',{text:'탑승 / 좌석'}),h('strong',{text:`${f.passenger_count??'—'} / ${f.seat_capacity??'—'}`}))),
      h('details',{class:'sr-extra'},h('summary',{text:'비행 경로와 상세 정보'}),this.flightDetail(f)));
    this.pickedNode.scrollTop=0;
  }
  tableBody(movements) {
    const h=this.el.bind(this), {review,filters}=this;
    const flights=this.tab==='flights',flexible=Boolean(review.summary?.capacity);
    const demand=flights?[]:(review.demand??[]).filter(row=>demandMatches(row,filters));
    const rows=flights?movements.rows:this.unservedOnly?demand.filter(row=>row.unserved_passengers>0):demand;
    const total=key=>demand.reduce((sum,row)=>sum+(row[key]??0),0);
    const metric=(label,value,unit)=>h('div',{},h('span',{text:label}),h('strong',{text:`${count(value)}${unit}`}));
    const hasGaps=demand.some(row=>row.unserved_passengers>0);
    const peak=demand.reduce((max,r)=>Math.max(max,r.carried_passengers??0),0);
    const filtered=filters.port||filters.hour!==''||(flights&&filters.direction);
    const body=h('div',{class:'sr-body sr-body--table'});
    if(!flights&&this.allocation)body.append(this.allocationSummary());
    const frame=h('div',{class:'sr-columns'});
    const side=h('aside',{class:'sr-aside'},
      flights?this.hourChart(movements.hours.map(r=>({hour:r.hour,left:r.departure,right:r.arrival})),false):this.passengerHours(),
      flights?null:this.analysis());
    const main=h('div',{class:'sr-results'});
    const top=h('div',{class:'sr-list-head'});
    if(flights){
      const info=h('div',{class:'sr-metrics'},metric('조회된 비행',rows.length,'편'));
      if(filtered)info.append(metric('주기장 출발',movements.departures,'편'),metric('착륙',movements.arrivals,'편'));
      top.append(info);
      if(!filtered)top.append(h('span',{class:'sr-guide',text:'비행편을 선택하면 경로와 시간표를 확인할 수 있습니다.'}));
    }else{
      const only=h('input',{type:'checkbox',id:'schedule-unserved-only',onchange:event=>{
        this.unservedOnly=event.target.checked;this.page=0;this.draw('schedule-unserved-only');
      }});
      only.checked=this.unservedOnly;
      top.append(filtered||!this.allocation?h('div',{class:'sr-metrics'},
        metric('구간 수요',total('passengers'),'명'),metric('탑승 배정',total('carried_passengers'),'명'),
        metric('미배정',total('unserved_passengers'),'명')):h('strong',{text:'구간별 배정'}),
        h('label',{class:'sr-unserved adt-check'},only,h('span',{text:'미배정만 보기'})));
      const blocked=(review.blocked_routes??[]).filter(row=>demandMatches(row,{...filters,hour:''}));
      if(blocked.length)side.prepend(h('details',{class:'sr-blocked'},
        h('summary',{text:`선택 범위에서 사용할 수 없는 항로 ${count(blocked.length)}개`}),
        h('ul',{},...blocked.map(r=>h('li',{},this.fixButton(r,`${this.portName(r.from)} → ${this.portName(r.to)}, ${r.reason}`))))));
    }
    main.append(top);
    const columns=flights?
      [['편명','flight_plan_id'],['기체','aircraft_id'],['출발지 → 도착지','route'],['주기장 출발','off_block_s'],['착륙','touchdown_s'],['탑승 / 좌석','passenger_count']]:
      [[flexible?'시간대':'희망 출발','hour'],['출발지 → 도착지','route'],...(flexible?[]:[['편성 대상','passengers']]),
        ['탑승','carried_passengers'],['미배정','unserved_passengers'],...(hasGaps?[['사유','']]:[])];
    const route=row=>[this.portName(row.origin_vertiport_id??row.from),this.portName(row.destination_vertiport_id??row.to)];
    const sort=this.sort[this.tab];
    if(sort){
      const lookup=r=>sort.key==='route'?route(r).join(' '):sort.key==='hour'?r.service_hour??r.hour:r[sort.key];
      const collator=new Intl.Collator('ko',{numeric:true});
      rows.sort((a,b)=>{
        const x=lookup(a),y=lookup(b);
        if(x==null||y==null)return Number(x==null)-Number(y==null);
        return sort.order*(typeof x==='number'?x-y:collator.compare(x,y));
      });
    }
    if(flights&&this.locatePick&&this.picked){
      const index=rows.indexOf(this.picked);
      if(index>=0)this.page=Math.floor(index/PAGE_SIZE);
    }
    const lastPage=Math.max(0,Math.ceil(rows.length/PAGE_SIZE)-1);
    this.page=Math.min(this.page,lastPage);
    const first=this.page*PAGE_SIZE;
    const headers=columns.map(([label,key])=>{
      const active=key&&sort?.key===key;
      const id='schedule-sort-'+key;
      const heading=key?h('button',{id,type:'button',onclick:()=>{
        this.sort[this.tab]={key,order:active?-sort.order:1};
        this.page=0;this.detail='';this.draw(id);
      }},h('span',{text:label}),this.icon(active?(sort.order===1?'up':'down'):'down',13)):label;
      return h('th',{scope:'col','aria-sort':active?(sort.order===1?'ascending':'descending'):undefined},heading);
    });
    const cells=(...values)=>values.map((value,i)=>h('td',{'data-key':columns[i][1]||'reason'},
      h('small',{class:'sr-column','aria-hidden':'true',text:columns[i][0]}),value));
    const tbody=h('tbody');
    for(const row of rows.slice(first,first+PAGE_SIZE)){
      const [origin,destination]=route(row);
      const leg=origin?h('span',{class:'sr-leg'},h('span',{text:origin}),h('span',{text:'→'}),h('span',{text:destination})):'구간 미지정';
      if(!flights){
        const gap=row.unserved_passengers>0;
        tbody.append(h('tr',{'data-gap':String(gap)},...cells(hourText(row.service_hour??row.hour),leg,
          ...(flexible?[]:[count(row.passengers)]),
          h('span',{class:'sr-volume'},h('strong',{text:count(row.carried_passengers)}),
            peak?h('progress',{max:peak,value:row.carried_passengers,'aria-label':'구간별 탑승 인원'}):null),
          count(row.unserved_passengers),
          ...(hasGaps?[gap?this.fixButton(row,(row.reasons??[]).join(', ')||'생성 조건 수정'):'—']:[]))));
        continue;
      }
      const id=row.flight_plan_id, expanded=this.detail===id;
      const toggle=()=>{
        this.closedDetail=expanded?id:null;
        this.picked=expanded?null:row;
        if(!this.picked)this.gantt?.select(null);
        this.detail=expanded?'':id;
        this.locatePick=true;
        this.draw('schedule-flight-'+id);
      };
      const pick=h('button',{type:'button',id:'schedule-flight-'+id,'aria-expanded':String(expanded),
        onclick:toggle},this.icon(expanded?'up':'down',14),h('span',{text:id}));
      const seats=row.seat_capacity,aboard=row.passenger_count;
      const load=h('span',{class:'sr-load'},h('strong',{text:Number.isFinite(aboard)?count(aboard):'—'}),
        h('span',{text:'/ '+(seats??'—')}),
        seats>0&&Number.isFinite(aboard)?h('progress',{value:aboard,max:seats,'aria-label':'좌석 배정'}):null);
      const model=this.modelLabel(row);
      const aircraft=model?h('span',{class:'sr-craft'},h('span',{text:row.aircraft_id}),h('small',{text:model})):row.aircraft_id||'—';
      tbody.append(h('tr',{'data-expanded':String(expanded),onclick:e=>{if(!e.target.closest?.('button'))toggle();}},
        ...cells(pick,aircraft,leg,clock(row.off_block_s),clock(row.touchdown_s),load)));
      if(expanded)tbody.append(h('tr',{class:'sr-expanded'},h('td',{colspan:String(columns.length)},
        h('button',{type:'button',class:'adt-btn adt-btn--s',id:'schedule-to-chart',
          text:'시간표에서 보기',onclick:()=>this.showTab('gantt','schedule-tab-gantt')}),this.flightDetail(row))));
    }
    if(rows.length)main.append(h('div',{class:'sr-table-scroll'},
      h('table',{'aria-label':flights?'비행편 목록':'구간별 배정'},h('thead',{},h('tr',{},...headers)),tbody)));
    else main.append(this.empty(flights?'조건에 맞는 편 없음':this.unservedOnly?'조건에 맞는 미배정 수요 없음':'조건에 맞는 수요 자료 없음'));
    const pager=(text,id,next,disabled)=>h('button',{type:'button',id,class:'adt-btn adt-btn--s',text,disabled:disabled?'':undefined,
      onclick:()=>{this.page=next;this.detail='';this.draw(next===lastPage?'sr-prev':next===0?'sr-next':id);}});
    if(lastPage>0)main.append(h('div',{class:'sr-paging'},
      h('span',{text:`${count(first+1)}–${count(Math.min(first+PAGE_SIZE,rows.length))} / ${count(rows.length)}`}),
      pager('이전','sr-prev',this.page-1,this.page===0),pager('다음','sr-next',this.page+1,this.page===lastPage)));
    frame.append(side,main);body.append(frame);
    return body;
  }
  flightDetail(f) {
    const h=this.el.bind(this), path=f.route_path??[];
    const item=(title,value)=>h('div',{},h('dt',{text:title}),h('dd',{text:value}));
    const model=this.models.get(f.aircraft_asset_id);
    const ground=f.ground_mode==='carrier'?'KADA 운반차':'자력 이동';
    const times=[f.off_block_s,f.lift_off_s,f.touchdown_s,f.in_block_s].every(Number.isFinite)
      ?` (출발 ${Math.round(f.lift_off_s-f.off_block_s)}초, 도착 ${Math.round(f.in_block_s-f.touchdown_s)}초)`:'';
    const idsByName=new Map();
    const route=path.map((node,index)=>{
      const id=typeof node==='string'?node:node.id;
      const pad=/^fato:([^:]+):(.+)$/.exec(id);
      const saved=this.review.waypoint_names?.[id] ?? node.name;
      const label=saved&&saved!==id?saved:pad?`${this.portName(pad[1])} ${pad[2]}`:/^rn-/.test(id)?`경유점 ${index+1}`:id;
      if (!idsByName.has(label)) idsByName.set(label,new Set());
      idsByName.get(label).add(id);
      return {id,label};
    });
    const stops=route.map(({id,label})=>{
      const siblings=idsByName.get(label);
      const text=siblings.size>1?`${label} (${[...siblings].indexOf(id)+1})`:label;
      return h('span',{class:'sr-stop',title:id,text});
    });
    return h('dl',{class:'sr-detail','aria-label':`${f.flight_plan_id} 편별 상세`},
      model?item('기종',`${model.name} (${model.extent_m.toFixed(1)} m)`):null,
      model?item('지상 소요 예정',ground+times):null,
      item('기체, 좌석',`${f.aircraft_id}, ${f.passenger_count}명 / ${f.seat_capacity}석`),
      f.flight_status==='arrival_unresolved'?item('편성 상태','도착 주기장 미확정'):null,
      Number.isFinite(f.demand_ready_s)?item('승객 준비 추정 시각',clock(f.demand_ready_s)):null,
      item('출발 주기장 → 패드',`${f.departure_stand_id||'미정'} → ${f.departure_fato_id||'미정'}`),
      item('도착 패드 → 주기장',`${f.arrival_fato_id||'미정'} → ${f.arrival_stand_id||'미정'}`),
      item('도착 주기장 진입',clock(f.in_block_s)),
      Number.isFinite(f.estimated_departure_soc_pct)&&Number.isFinite(f.estimated_arrival_soc_pct)?
        item('예상 잔량 (출발 → 도착)',`${f.estimated_departure_soc_pct.toFixed(1)}% → ${f.estimated_arrival_soc_pct.toFixed(1)}%`):null,
      Number.isFinite(f.required_departure_soc_pct)?
        item('출발에 필요한 최소 잔량',f.required_departure_soc_pct.toFixed(2)+'%'):null,
      Number.isFinite(this.review.summary?.charger_kw)?
        item('충전기 정격 출력',this.review.summary.charger_kw+' kW'):null,
      f.charge_window_s>0?item('출발 전 충전 가능 시간',`${Math.floor(f.charge_window_s/60)}분 ${Math.floor(f.charge_window_s%60)}초`):null,
      Number.isFinite(f.departure_resource_wait_s)?item('출발 슬롯 조정',`${Math.round(f.departure_resource_wait_s)}초`):null,
      Number.isFinite(f.route_distance_m)?item('비행 거리',`${(f.route_distance_m/1000).toLocaleString('ko-KR',{maximumFractionDigits:1})} km`):null,
      h('div',{class:'sr-route'},h('dt',{text:'배정 항로'}),h('dd',{},
        ...(stops.length?stops.flatMap((stop,i)=>i?[' → ',stop]:[stop]):['경유점 정보 없음']),
        stops.length?h('details',{},h('summary',{text:'경유점 ID'}),h('p',{text:route.map(stop=>stop.id).join(' → ')})):null)));
  }
  fixButton(row,text) {
    return this.el('button',{type:'button',class:'adt-btn adt-btn--quiet adt-btn--s sr-fix',text,
      title:'생성 조건 수정', disabled:this.busy?'':undefined,
      onclick:()=>{const edit=this.actions.onEdit;this.close();edit?.(row);}});
  }
  // One press: the day goes onto the decks and the operation console opens on
  // it, so the window has nothing left to offer and closes. If the console
  // could not open, the day is still applied and the button opens it instead.
  async apply() {
    if (this.busy||!this.review.flights.length) return;
    const actions=this.actions;
    // Leave the (potentially very large) timeline alone while the map opens.
    // A failed attempt redraws the review below with the retry action.
    this.busy=true; this.message='';
    const button=this.root?.querySelector('#schedule-review-apply');
    if(button){
      button.disabled=true;
      button.textContent=actions.applied?'운항 모드 여는 중':'적용 중';
    }
    let opened=false;
    try {
      if (actions.applied) opened=Boolean(await actions.onOpenControl?.());
      else {
        if(actions.controlOpen?.())throw new Error('운항 모드에서 기존 운항을 종료한 후 다시 적용해 주세요.');
        opened=Boolean(await actions.onApply(()=>{actions.applied=true;}));
        actions.applied=true;
      }
    } catch (error) {
      if (this.actions===actions) this.message=error?.message || '시간표 적용 실패';
    } finally {
      if (this.actions===actions) {
        this.busy=false;
        // The answer to the press is heard once, with what the screen then shows: the console
        // standing ready, or the reason it is not. Said before this window goes, so its
        // closing adds nothing.
        soundCue(opened?'ntf.ready':'ntf.error',{},this.document);
        if (opened) this.close();
        else {
          if (actions.applied && !this.message) this.message='적용 완료, 운항 모드 전환 실패';
          this.draw();
        }
      }
    }
  }
}
