import {renderFatos,renderFlows,loadFlows,decisionText} from './operations_flows.js';
import {OperationsDiagnostics} from './operations_diagnostics.js';
import {buildElement as el} from '../../../../../platform/web/dom_builder.js';
import {iconLabel} from '../../../../../platform/web/shell/icons.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';
import {hourlyChart,rankingChart,holdRankingChart,value,minutes,percent,clock,withCommas} from './operations_charts.js';

const BASE='/api/simulation/analysis';
const STATES={completed:'착륙 완료',active:'운항 중',scheduled:'예정',overdue:'미출발',cancelled:'취소',failed:'비행 오류'};
const GROUPS=[
  {id:'summary',label:'요약',views:[['overview','전체 평가']]},
  {id:'performance',label:'운항 내역',views:[['sorties','비행편'],['ports','버티포트'],['fleet','기체'],['fatos','이착륙장']]},
  {id:'causes',label:'원인 분석',views:[['diagnostics','대기 원인'],['plan_fit','계획과 실제'],['flows','운항 판단']]},
];
function recordLabel(record) {
  const date=record.date||'날짜 미상';
  const at=Number.isFinite(record.observed_s) ? `${date}, ${clock(record.observed_s)}까지` : date;
  if (Number.isFinite(record.flights) && (!record.name || /^생성된 비행계획,/.test(withCommas(record.name)))) {
    return `${at}, 계획 ${value(record.flights)}편`;
  }
  return `${at}, ${record.name||'운항 기록'}`;
}

// A repeat run can leave a short checkpoint from the next day above a full day.
// Crossing the planned end does not guarantee that every flight arrived.
function recentDays(records) {
  const days=records.filter(r=>r.recorded && r.source!=='physical' && !r.id.startsWith('physical:') && r.flights>0);
  const throughEnd=days.find(r=>Number.isFinite(r.planned_end_s)&&r.observed_s>=r.planned_end_s);
  return throughEnd && throughEnd!==days[0] ? [days[0],throughEnd] : days.slice(0,1);
}

const groupFor=tab=>GROUPS.find(group=>group.views.some(([id])=>id===tab))||GROUPS[0];
const MILESTONES=new Set(['off_block','takeoff','hold','hold_released','touchdown','in_block','pilot_failed','cancelled']);
const EVENT_NAMES={
  ground_route_proposals:'지상 경로 후보',holding_route_assigned:'대기 경로 배정',taxi_requested:'지상 이동 요청',
  ground_decision:'지상 이동 판단',stand_cleared:'주기장 출발 확인',pilot_guidance:'비행 유도',
  pilot_energy_advisory:'도착 배터리 예측',holding_movement:'대기 위치 이동',holding_rejoin_complete:'접근 경로 복귀',circular_wait:'순환 대기',circular_wait_ended:'순환 대기 해소',
  final_arrival_authorized:'최종 착륙 허가',gate_reassigned:'주기장 변경',arrival_gate_assigned:'도착 주기장 배정',
  approach_suspended:'접근 일시 중단',battery_low:'배터리 잔량 낮음 (기록만)',battery_critical:'배터리 임계 잔량 (기록만)',battery_depleted:'배터리 소진 (가상 비행 유지)',battery_flight_start:'출발 배터리',battery_flight_end:'도착 배터리',battery_sample:'에너지 표본',charging_connected:'충전기 연결',charging_disconnected:'충전기 분리',charging_complete:'충전 완료',charging_unavailable:'충전기 없음',psu_decision:'운항 판단',takeoff:'이륙 개시',off_block:'주기장 출발',touchdown:'착륙',in_block:'주기장 도착',hold:'대기 지시',hold_released:'대기 해제',cancelled:'취소',pilot_failed:'비행 오류',arrival_request:'접근 요청',traffic_advisory:'교통 안내'};
// An analysis the viewer waited longer than this for is heard arriving (2026-12-09 sound plan, 10.10).
const SLOW_MS=3000;
const EMPTY_FILTERS=()=>({vertiport:'',aircraft:'',status:'',query:'',fato:'',decision_reason:'',hour:-1,hold_hour:-1,delay_bin:-1,page:1});

export class OperationsAnalysis {
  constructor({document=globalThis.document,getJSON,isSideVisible=()=>false,onOpen=()=>{},onRecording=()=>{},onAircraft=()=>{},onSetup=null,onLayoutChange=()=>{},pollMs=5000,
    now=()=>globalThis.performance.now()}){
    this.doc=document;this.get=getJSON;this.isSideVisible=isSideVisible;this.onOpen=onOpen;this.onRecording=onRecording;this.onAircraft=onAircraft;this.onSetup=onSetup;this.onLayoutChange=onLayoutChange;
    this.recording='current';this.records=[];this.report=null;this.filters=EMPTY_FILTERS();this.tab='overview';this.version=0;this.request=0;
    this.recordsRequest=0;this.inspectRequest=0;
    this.holdBreakdown=new Map();this.holdBreakdownAt=0;this.holdBreakdownLoading=false;
    this.diagnostics=new OperationsDiagnostics({view:this});
    this.pollMs=pollMs;this.history=[];this.lastViews={performance:'sorties',causes:'diagnostics'};
    this.now=now;
  }
  e(tag,props,...children){return el(this.doc,tag,props,...children);}
  visible(){return !this.destroyed&&!this.doc.hidden&&((this.window&&(!this.workspaceHost||this.workspaceActive))||this.isSideVisible());}
  startPolling(){if(this.timer||this.destroyed)return;this.timer=setInterval(()=>{if(this.visible())void this.refresh({automatic:true});},this.pollMs);this.timer?.unref?.();}
  button(text,onclick,props={}){return this.e('button',{type:'button',text,onclick,'data-focus':text,...props});}
  focusKey(root){const active=root?.getRootNode?.().activeElement??this.doc.activeElement;return root?.querySelectorAll('button')&&[...root.querySelectorAll('button')].includes(active)?active.getAttribute('data-focus'):null;}
  restoreFocus(root,key){if(key)[...root.querySelectorAll('button')].find(b=>b.getAttribute('data-focus')===key)?.focus?.({preventScroll:true});}
  note(text){return this.e('p',{class:'oa-note',text});}
  heading(text,aside=''){return this.e('div',{class:'oa-section-head'},this.e('h3',{text}),this.e('span',{text:aside}));}
  query(extra={}){return new URLSearchParams({recording:this.recording,...extra}).toString();}
  async loadRecords(){
    const id=++this.recordsRequest;
    try{
      const data=await this.get(`${BASE}/records`);
      if(this.destroyed||id!==this.recordsRequest)return;
      this.records=data.records||[];
      this.paintSelectors();
      this.paintStatus();
      if(this.content?.querySelector('.oa-start'))this.content.replaceChildren(this.emptyReport());
    }catch{ /* Current analysis remains available when the archive directory cannot be read. */ }
  }
  selector(){
    const select=this.e('select',{'aria-label':'분석 대상 운항 기록',onchange:event=>this.choose(event.target.value)});
    this.fillSelector(select);return select;
  }
  fillSelector(select){
    if(!select)return;
    const labels=this.records.map(recordLabel),seen=new Set(),duplicates=new Set();
    for(const label of labels){if(seen.has(label))duplicates.add(label);seen.add(label);}
    select.replaceChildren(this.e('option',{value:'current',text:'현재 화면의 운항',title:'보고 있는 운항 자동 선택'}),
      this.e('option',{value:'physical',text:'실시간 운항'}),this.e('option',{value:'simulation',text:'현재 시뮬레이션'}),
      ...this.records.map((r,i)=>this.e('option',{value:r.id,
        text:duplicates.has(labels[i])?`${labels[i]} (${r.id.slice(-6)})`:labels[i]})));
    select.value=this.recording;
  }
  paintSelectors(){this.fillSelector(this.sideSelect);this.fillSelector(this.mainSelect);}
  choose(id){
    if(id===this.recording)return;
    const filtered=this.history.length>0||JSON.stringify(this.filters)!==JSON.stringify(EMPTY_FILTERS());
    this.recording=id;this.version++;this.request++;this.report=null;this.selected=null;this.sortieData=null;
    this.holdBreakdown.clear();this.holdBreakdownAt=0;
    this.diagnostics.choose(id);
    if(this.window&&(!this.workspaceHost||this.workspaceActive))this.onRecording(id);
    this.filters=EMPTY_FILTERS();this.history=[];this.showIdlePads=false;this.resetNotice=filtered?'기록 변경, 필터 초기화':'';
    this.signature=null;this.error='';this.paintSelectors();this.paintSide();this.paintMain();void this.refresh();
  }
  render(body){
    this.side=this.e('section',{class:'oa-side'});this.sideSelect=this.selector();
    this.sideContent=this.e('div',{class:'oa-side-content'});
    this.side.append(this.e('label',{class:'oa-label',text:'분석 대상'}),this.sideSelect,this.sideContent);
    body.replaceChildren(this.side);this.startPolling();this.paintSide();void this.loadRecords();void this.refresh();
  }
  async refresh({automatic=false}={}){
    if(!this.visible()||this.pending)return;
    // Only an explicitly selected, completed archive is immutable. The current source may switch days.
    const meta=this.report?.meta;
    if(automatic&&!this.error&&!this.mainError&&this.report?.available&&meta?.recorded
      &&meta.state==='finished'&&meta.scenario_id===this.recording)return;
    this.pending=true;const version=this.version,recording=this.recording;
    // With nothing of the record on screen yet, the viewer waits for this answer from now.
    const asked=this.report?null:this.now();
    try{
      const data=await this.get(`${BASE}?${this.query()}`);
      if(this.destroyed||version!==this.version||recording!==this.recording)return;
      const waited=asked===null?0:this.now()-asked;
      const reset=this.report?.meta?.scenario_id&&this.report.meta.scenario_id!==data.meta?.scenario_id;
      if(reset){void this.loadRecords();this.showIdlePads=false;this.filters=EMPTY_FILTERS();this.history=[];this.resetNotice='운항 기록 변경, 필터 초기화';this.selected=null;this.sortieData=null;this.request++;this.diagnostics.choose();this.holdBreakdown.clear();this.holdBreakdownAt=0;}
      const signature=JSON.stringify(data),changed=signature!==this.signature,hadError=Boolean(this.error);this.signature=signature;this.report=data;this.error='';
      if(changed||hadError)this.paintSide();this.paintStatus();
      if(changed||this.mainError){this.mainError=false;this.paintMain();}
      // An analysis the viewer sat waiting for is heard arriving, once it is on screen (shell/sound). One that
      // came at once says no more than its window did, and the refresh every few seconds is never heard.
      if(waited>SLOW_MS&&data.available&&this.visible())soundCue('ntf.done',{elapsedMs:waited},this.doc);
      if(this.visible()&&this.window&&this.tab==='fleet')void this.loadHoldBreakdowns();
      if(this.visible()&&this.window&&this.tab==='sorties')await this.loadSorties();
      if(this.visible()&&this.window&&['diagnostics','plan_fit'].includes(this.tab))await this.diagnostics.refresh();
      if(this.visible()&&this.window&&this.tab==='flows'&&!this.flowBefore&&!this.flowHost?.querySelector('details[open]'))await loadFlows(this);
    }catch(error){
      if(version===this.version){this.error=/404/.test(error?.message||'')?
        (recording==='current'?'서버에 분석 기능 없음, 서버 업데이트 필요':'저장 기록 없음, 다른 기록 선택'):
        (this.report?'수신 지연, 마지막 수신값 표시':'연결 실패');this.mainError=true;this.paintStatus();this.paintSide();
        if(!this.report?.available)this.paintMain();}
    }finally{this.pending=false;if(!this.destroyed&&version!==this.version&&this.visible())void this.refresh();}
  }
  caption(){
    if(!this.report?.available)return '분석할 비행계획 없음';
    const m=this.report.meta,t=this.report.totals;
    const status=m.state==='finished'?(t.completed===t.planned?'모든 편 도착':'기록 종료'):
      ({playing:'진행 중',paused:'일시정지',ready:'시작 전'}[m.state]||'기록');
    const source=m.source_label||(m.source_kind==='physical'?'실시간 운항':m.recorded?'저장한 운항':'시뮬레이션');
    const dated=m.recorded && this.records.some(r=>r.id===this.recording && r.date===m.date && r.observed_s===m.observed_s);
    const when=dated?[]:[m.date||'날짜 미상',`${clock(m.observed_s)} 기준`];
    return [source,...when,status,m.stale&&'수신 지연 (마지막 기록)',m.legacy&&'이전 기록'].filter(Boolean).join(', ');
  }
  kpis(items,small=false){return this.e('div',{class:`oa-kpis${small?' oa-kpis-small':''}`},...items.map(([label,n,unit,action])=>{
    const tag=action?'button':'div';return this.e(tag,{class:'oa-kpi',...(action?{type:'button',onclick:action,'data-focus':label}:{})},
      this.e('span',{text:label}),this.e('strong',{text:n}),this.e('small',{text:unit}));
  }));}
  paintSide(){
    if(!this.sideContent)return;
    const focused=this.focusKey(this.sideContent);
    const r=this.report;
    this.sideContent.replaceChildren(this.note(this.caption()));
    if(this.error)this.sideContent.append(this.e('p',{class:'oa-error',role:'status',text:this.error}));
    if(!r?.available){this.sideContent.append(this.note(this.error?'분석 연결 재시도 가능':'운항 기록 읽는 중 또는 선택된 계획 없음'),this.button('다시 불러오기',()=>void this.refresh()),this.button('수신과 송신 기록 보기',()=>this.open('flows')));return;}
    const t=r.totals;
    this.sideContent.append(this.kpis([
      ['착륙 완료',value(t.completed),`일일 계획 ${value(t.planned)}편`,()=>this.drill({status:'completed'})],
      ['도착률',percent(t.due_arrival_pct),'현재까지 도착 예정인 편 기준',()=>this.open('overview')],
      ['배정 인원 합계',value(t.transported_passengers),'도착한 편의 배정 인원 (명)',()=>this.open('overview')],
      ['누적 공중 대기',minutes(t.hold_total_s),`${value(t.held_sorties)}편에서 대기 발생`,()=>this.drill({status:'held'})],
    ],true));
    this.sideContent.append(iconLabel(this.doc,this.button('운항 결과 열기',()=>this.open('overview'),{class:'oa-primary'}),'external','운항 결과 열기'),
      this.heading('먼저 확인할 버티포트','혼잡 발생 비율'),
      rankingChart(this.doc,[...r.vertiports].sort((a,b)=>(b.congestion_pct||0)-(a.congestion_pct||0)),{
        label:p=>p.name,metric:p=>p.congestion_pct,format:percent,ceiling:100,limit:3,onPick:p=>this.drill({vertiport:p.id})}),
      this.heading('기체별 대기','누적 상위 3대'),
      rankingChart(this.doc,[...r.aircraft].sort((a,b)=>b.hold_total_s-a.hold_total_s),{
        label:a=>a.id,metric:a=>a.hold_total_s,format:minutes,limit:3,onPick:a=>this.drill({aircraft:a.id})}),
      this.button(`이착륙장 변경 ${value(r.decisions?.fato_reassignments)}건, 판단 이력 보기`,()=>this.open('flows'),{class:'oa-text-button'}),
      this.note(`운항 중 ${value(t.in_progress)}편, 미출발 ${value(t.overdue)}편, 향후 예정 ${value(t.future)}편`),
      Object.assign(this.note('혼잡: 출발이나 도착 지연 5분 초과 또는 도착 대기 발생 비율'),{title:'그래프를 누르면 해당 비행편 열기'}));
    this.restoreFocus(this.sideContent,focused);
  }
  mountWorkspace(host){
    if(!host)return;
    if(this.window&&!this.workspaceHost)this.close();
    this.workspaceHost=host;this.workspaceActive=true;
    if(this.window){host.replaceChildren(this.window);this.activateWorkspace();return this.window;}
    this.open(this.tab,{preserveHistory:true});
    void this.loadRecords();
    return this.window;
  }
  activateWorkspace(){
    if(!this.workspaceHost||this.destroyed)return;
    this.workspaceActive=true;this.onRecording(this.recording);this.startPolling();this.paintMain();void this.loadRecords();void this.refresh();
    if(this.tab==='fleet')void this.loadHoldBreakdowns();
    if(this.tab==='sorties')void this.loadSorties();
    if(this.tab==='flows')void loadFlows(this);
  }
  deactivateWorkspace(){
    if(!this.workspaceHost||!this.workspaceActive)return;
    this.workspaceActive=false;this.onRecording('current');this.version++;this.request++;this.inspectRequest++;this.flowRequest=(this.flowRequest||0)+1;
    this.diagnostics.deactivate();
  }
  unmountWorkspace(){if(!this.workspaceHost)return;this.deactivateWorkspace();this.close();}
  open(tab='overview',{preserveHistory=false}={}){
    if(!GROUPS.some(group=>group.views.some(([id])=>id===tab)))tab='overview';
    if(!preserveHistory)this.history=[];
    this.resetNotice='';
    if(this.tab!==tab)this.diagnostics.deactivate();
    if(this.tab!==tab&&this.content)this.content.scrollTop=0;
    this.tab=tab;const group=groupFor(tab);if(group.id!=='summary')this.lastViews[group.id]=tab;
    this.onOpen();this.startPolling();
    if(!this.workspaceHost||this.workspaceActive)this.onRecording(this.recording);
    if(!this.window){
      this.window=this.e('section',{class:`oa-window glass${this.workspaceHost?' oa-workspace':''}`,'aria-label':'운항 결과'});
      this.mainSelect=this.selector();this.statusNode=this.e('p',{class:'oa-status'});this.errorNode=this.e('p',{class:'oa-error',role:'status'});
      this.tabs=this.e('div',{class:'oa-tabs',role:'tablist','aria-label':'운항 분석 분류'});
      this.subtabs=this.e('nav',{class:'oa-subtabs','aria-label':'운항 분석 세부 화면'});
      this.context=this.e('div',{class:'oa-context',role:'status'});
      this.content=this.e('div',{class:'oa-content',role:'tabpanel',id:'oa-tab-content'});
      this.window.append(this.e('header',{class:'oa-window-head'},
        this.e('div',{},this.e('h2',{text:'운항 결과'})),
        this.button('×',()=>this.close(),{'aria-label':'운항 분석 상세 닫기',class:'oa-close',...(this.workspaceHost?{hidden:true}:{})})),
        this.e('div',{class:'oa-toolbar'},this.mainSelect,this.button('새로고침',()=>{void this.loadRecords();void this.refresh();void this.diagnostics.refresh(true);}),
          this.e('a',{class:'oa-export',download:'',href:`${BASE}/export?${this.query()}`,text:'CSV 내려받기'})),
        this.statusNode,this.errorNode,this.tabs,this.subtabs,this.context,this.content);
      if(this.workspaceHost)this.workspaceHost.replaceChildren(this.window);
      else this.doc.body.append(this.window);
      this.window.onkeydown=event=>{if(event.key==='Escape'&&!this.workspaceHost){event.preventDefault();event.stopPropagation();this.close();}};
    }
    this.paintMain();this.paintStatus();void this.refresh({automatic:true});
    if(this.visible()&&tab==='fleet')void this.loadHoldBreakdowns();
    if(this.visible()&&tab==='sorties')void this.loadSorties();
    if(this.visible()&&tab==='flows')void loadFlows(this);
  }
  close(){
    if(!this.destroyed&&this.window&&(!this.workspaceHost||this.workspaceActive))this.onRecording('current');
    this.diagnostics.deactivate();this.window?.remove();this.window=null;this.tableView=null;this.flowHost=null;this.flowHistory=null;this.flowRequest=(this.flowRequest||0)+1;this.request++;this.mainSelect=null;this.content=null;this.selected=null;this.workspaceHost=null;this.workspaceActive=false;this.side?.querySelector('.oa-primary')?.focus?.();}
  destroy(){this.destroyed=true;this.version++;clearInterval(this.timer);this.timer=null;this.close();this.diagnostics.destroy();this.side=null;}
  paintStatus(){if(!this.window)return;this.statusNode.textContent=this.caption();this.errorNode.textContent=this.error||'';this.errorNode.hidden=!this.error;
    const empty=String(!this.report?.available);
    if(this.window.dataset.empty!==empty){this.window.dataset.empty=empty;this.onLayoutChange?.();}
  }
  paintTabs(){
    if(this.paintedTabs===this.tabs&&this.paintedTab===this.tab)return;
    this.paintedTabs=this.tabs;this.paintedTab=this.tab;
    const current=groupFor(this.tab);
    // A tab pressed is heard by being a tab (shell/sound). One reached with the arrow keys has no press to be
    // heard by and says so itself, and a view under the tabs names its sound, the one showing none.
    this.tabs.replaceChildren(...GROUPS.map((group,index)=>this.button(group.label,()=>this.open(group.id==='summary'?'overview':this.lastViews[group.id]||group.views[0][0]),{
      role:'tab',id:`oa-category-${group.id}`,'aria-selected':String(current.id===group.id),'aria-controls':'oa-tab-content',tabindex:current.id===group.id?0:-1,
      onkeydown:event=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){
        event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?GROUPS.length-1:(index+(event.key==='ArrowRight'?1:GROUPS.length-1))%GROUPS.length;
        const target=GROUPS[next];if(next!==index)soundCue('ui.tab',{},this.doc);
        this.open(target.id==='summary'?'overview':this.lastViews[target.id]||target.views[0][0]);this.tabs.children[next]?.focus?.();}}
    })));
    this.subtabs.replaceChildren(...current.views.map(([id,label])=>this.button(label,()=>this.open(id),{
      class:'oa-subtab','aria-current':this.tab===id?'page':undefined,'data-view':id,'data-sound':this.tab===id?'none':'ui.tab'})));
    this.subtabs.hidden=current.views.length===1;
    this.content.setAttribute('aria-labelledby',`oa-category-${current.id}`);
  }
  paintContext(){
    if(!this.context)return;
    const group=groupFor(this.tab),label=group.views.find(([id])=>id===this.tab)?.[1]||group.label;
    const trail=this.history.length?[groupFor(this.history.at(-1).tab).label,group.label,label]:[group.label,label];
    const f=this.filters,facets=this.tab==='sorties'?[
      f.vertiport&&`버티포트 ${this.portName(f.vertiport)}`,f.aircraft&&`기체 ${f.aircraft}`,
      f.status&&`상태 ${STATES[f.status]||f.status}`,f.query&&`검색 ${f.query}`,f.fato&&`이착륙장 ${f.fato}`,
      f.decision_reason&&`판단 ${decisionText(f.decision_reason)}`,f.hour>=0&&`${f.hour}시`,f.hold_hour>=0&&`대기 ${f.hold_hour}시`,
      f.delay_bin>=0&&`지연 ${this.report?.delay_bins?.[f.delay_bin]?.label||f.delay_bin}`,
    ].filter(Boolean):[];
    this.context.hidden=!this.history.length&&!facets.length&&!this.resetNotice;
    if(this.context.hidden){this.context.replaceChildren();return;}
    this.context.replaceChildren(...(this.history.length?[this.button('← 이전 보기',()=>this.back(),{class:'oa-back'})]:[]),
      this.e('span',{class:'oa-breadcrumb',text:`${trail.join(' › ')}${facets.length?` (${facets.join(', ')})`:''}`}));
    if(this.resetNotice)this.context.append(this.e('span',{class:'oa-reset-notice',text:this.resetNotice}));
  }
  back(){
    const prior=this.history.pop();if(!prior)return;
    this.filters={...prior.filters};this.selected=prior.selected;this.sortieData=null;this.formKey=null;
    this.open(prior.tab,{preserveHistory:true});
  }
  emptyReport(){
    if(!this.report&&!this.error)return this.note('불러오는 중');
    const days=this.recording==='current'&&!this.error?recentDays(this.records):[];
    const box=this.e('section',{class:'oa-start'},
      this.e('h3',{text:days.length?'저장한 운항 일정 열기':this.error?'운항 기록 확인 불가':'분석 자료 없음',
        title:days.length||this.error?null:'운항 기록을 고르면 비행 편수, 지연, 버티포트별 실적 표시'}));
    if(days.length){
      for(const day of days)box.append(this.button(recordLabel(day),()=>this.choose(day.id),{class:'oa-recent'}));
    }else{
      // The way to an analysis is the list above and the buttons below; what it shows is said on hover over the heading.
    }
    if(this.onSetup){
      box.append(this.e('div',{class:'oa-start-actions'},
        this.button('운항 일정 만들기',()=>this.onSetup('multi'),{class:'adt-btn adt-btn--primary oa-start-multi'}),
        this.button('비행 기록 보기',()=>this.onSetup('records'),{class:'adt-btn oa-start-records'})));
    }
    return box;
  }
  paintMain(){
    if(!this.window)return;
    this.paintTabs();this.paintContext();this.paintStatus();
    const download=this.window.querySelector('.oa-export');
    download.hidden=!this.report?.available;
    download.setAttribute('href',`${BASE}/export?${this.query()}`);
    if(['diagnostics','plan_fit'].includes(this.tab)){this.diagnostics.activate(this.tab);return;}
    if(!this.report?.available&&this.tab==='flows'){this.content.replaceChildren();renderFlows(this);return;}
    if(!this.report?.available){this.content.replaceChildren(this.emptyReport());return;}
    if(this.tab==='sorties'){
      // Keep the form and focused inputs stable across the 5-second refresh.
      if(this.formKey!==`${this.recording}/${this.report.meta.scenario_id}`||!this.content.querySelector('.oa-filter-form'))this.renderSorties();
      return;
    }
    const restore=this.tablePosition(this.content);
    const scroll=this.content.scrollTop,focused=this.focusKey(this.content);this.content.replaceChildren();
    if(this.tab==='overview')this.renderOverview();
    if(this.tab==='ports')this.renderPorts();
    if(this.tab==='fleet')this.renderFleet();
    if(this.tab==='fatos')renderFatos(this);
    if(this.tab==='flows')renderFlows(this);
    restore();this.content.scrollTop=scroll||0;
    this.restoreFocus(this.content,focused);
  }
  // Under a card's name, what it counts in a few words; how it is counted and what a press does is said on hover
  // ([shown, hover]), not as sentences always on screen (DESIGN.md 글).
  card(title,subtitle,...children){
    const [shown,more]=Array.isArray(subtitle)?subtitle:[subtitle,''];const note=this.note(shown);if(more)note.title=more;
    return this.e('section',{class:'oa-card'},this.heading(title),note,...children);
  }
  renderOverview(){
    const r=this.report,t=r.totals;
    this.content.append(this.kpis([
      ['계획 / 도착',`${value(t.planned)} / ${value(t.completed)}`,'착륙한 비행편 기준'],
      ['정시 도착률',percent(t.on_time_pct),`${value(t.on_time_count)} / ${value(t.on_time_denominator)}편, 지연 5분 이내`],
      ['평균 도착 지연',minutes(t.arrival_delay.mean_s),'일찍 도착하면 지연 0분'],
      ['배정 인원 합계',value(t.transported_passengers),'도착한 편의 배정 인원 (명)'],
    ]),this.card('시간대별 계획과 실제 착륙',['시간당 편수','기준 시각 이후의 계획은 아직 평가하지 않습니다.'],
      hourlyChart(this.doc,r.hourly,r.meta.observed_s,hour=>this.drill({hour}))),
      this.e('div',{class:'oa-grid-2'},
        this.card('도착 지연 분포',['지연 시간별 편수',`착륙한 편 기준, 지연 95백분위 ${minutes(t.arrival_delay.p95_s)}`],rankingChart(this.doc,r.delay_bins.map((b,i)=>({...b,id:i})),{
          label:b=>b.label,metric:b=>b.count,onPick:b=>this.drill({delay_bin:b.id}),limit:5})),
        this.card('시간대별 대기 지시',['지시 구간을 기체별로 더한 시간 (분)','대기 지시부터 해제 또는 착륙까지의 합계로, 기체가 계산한 공중 대기와 다를 수 있습니다.'],rankingChart(this.doc,[...r.hourly].filter(h=>h.hold_aircraft_minutes>0).sort((a,b)=>b.hold_aircraft_minutes-a.hold_aircraft_minutes),{
          label:h=>`${Math.floor(h.hour_s/3600)}시`,metric:h=>h.hold_aircraft_minutes,format:n=>`${value(n,1)}`,onPick:h=>this.drill({hold_hour:Math.floor(h.hour_s/3600)}),limit:6}))),
      this.card('예정 시각이 지난 비행편',['현재까지 출발 또는 도착 예정인 편 기준','예정 시각이 지난 편 중 실제 출발하거나 도착한 비율입니다.'],
        this.kpis([['출발률',percent(t.due_departure_pct),`예정 ${value(t.due_departures)}편`],
          ['도착률',percent(t.due_arrival_pct),`예정 ${value(t.due_arrivals)}편`],
          ['미출발',value(t.overdue),'취소와 오류 제외'],
          ['취소 / 오류',`${value(t.cancelled)} / ${value(t.failed)}`,'비행편 수']])));
    const details=this.e('details',{class:'oa-definitions'},this.e('summary',{text:'지표 계산 기준과 기록 범위'}));
    const definitions={
      passengers:'도착한 비행편에 배정한 인원을 더합니다. 같은 사람이 두 편을 이용하면 두 번 셉니다.',
      hold:'기체별 공중 대기는 비행 중 누적한 시간입니다. 시간대별 대기 지시는 대기 시작부터 해제 또는 착륙까지의 기록을 더합니다.',
    };
    for(const [key,text] of Object.entries(r.definitions))details.append(this.note(definitions[key]||text));
    details.append(this.note(`착륙한 편 기준, 지연 95백분위 ${minutes(t.arrival_delay.p95_s)}`));
    details.append(this.note('P95는 작은 값부터 정렬했을 때 95% 지점의 값입니다.'));
    if(r.meta.legacy)details.append(this.note('이전 기록에 탑승객 자료가 없어 배정 인원을 계산할 수 없습니다.'));
    this.content.append(details);
  }
  // A five-second update must not move a reader back to the top of a long table.
  tablePosition(root,scope=''){
    const key=JSON.stringify([this.recording,this.report?.meta?.scenario_id,this.tab,scope]);
    const same=key===this.tableView;
    this.tableView=key;
    if(!same)return ()=>{};
    const positions=Array.from(root.querySelectorAll('.oa-table-wrap'),el=>el.scrollTop);
    const guides=Array.from(root.querySelectorAll('.oa-percentile'),el=>el.open);
    return ()=>{
      root.querySelectorAll('.oa-percentile').forEach((el,i)=>{if(guides[i])el.open=true;});
      root.querySelectorAll('.oa-table-wrap').forEach((el,i)=>{if(positions[i])el.scrollTop=positions[i];});
    };
  }
  table(headers,rows,{stack=false}={}){
    const head=this.e('tr',{},...headers.map(text=>this.e('th',{scope:'col',text})));
    const body=rows.map(cells=>this.e('tr',{},...cells.map((cell,i)=>this.e('td',{},
      headers[i]&&this.e('span',{class:'oa-field-name','aria-hidden':'true',text:headers[i]}),
      typeof cell==='object'?cell:this.e('span',{text:cell})))));
    const table=this.e('div',{class:'oa-table-wrap'},this.e('table',{class:'oa-table'},
      this.e('thead',{},head),this.e('tbody',{},...body)));
    // Flights, event logs and the inspector each have a dedicated narrow layout.
    if(stack)return table;
    const percentiles=headers.some(h=>/P(50|80|95)\b/.test(h));
    return this.e('div',{class:'oa-measures'},
      percentiles&&this.e('details',{class:'oa-log oa-percentile'},
        this.e('summary',{text:'P50, P80, P95 읽는 법'}),
        this.note('P50은 중앙값입니다. P80과 P95는 작은 값부터 나열했을 때 각각 80%와 95% 지점의 값입니다.')),
      table);
  }
  portName(id){return this.report?.vertiports.find(p=>p.id===id)?.name||id;}
  renderPorts(){
    const ports=[...this.report.vertiports].sort((a,b)=>(b.congestion_pct||0)-(a.congestion_pct||0));
    this.content.append(this.card('버티포트별 혼잡 발생 비율',['5분 초과 지연 또는 도착 대기가 있었던 비율','0–100% 고정 축, 출발 지연 5분 초과 또는 도착 대기나 지연 5분 초과 (시설 점유율과 별개)'],
      rankingChart(this.doc,ports,{label:p=>p.name,metric:p=>p.congestion_pct,format:percent,ceiling:100,limit:15,onPick:p=>this.drill({vertiport:p.id})})),
      this.card('버티포트별 일일 결과',['출발과 착륙을 각각 한 번으로 집계','출발편과 도착편에 배정된 인원을 더합니다.'],
      this.table(['버티포트','출발 계획 / 실제','착륙 계획 / 실제','총 운항','승하차 배정 인원','혼잡 발생','도착 대기 평균 / P95','최대 동시 대기'],
        ports.map(p=>[this.button(p.name,()=>this.drill({vertiport:p.id}),{class:'oa-text-button'}),
          `${value(p.departure.planned)} / ${value(p.departure.departed)}`,`${value(p.arrival.planned)} / ${value(p.arrival.completed)}`,
          value(p.movements),value(p.passenger_movements),`${percent(p.congestion_pct)} (${p.affected_movements}/${p.observed_movements})`,
          `${minutes(p.arrival.hold.mean_s)} / ${minutes(p.arrival.hold.p95_s)}`,value(p.peak_holding)]))));
  }
  renderFleet(){
    const fleet=[...this.report.aircraft].sort((a,b)=>b.hold_total_s-a.hold_total_s);
    this.content.append(this.card('기체별 누적 공중 대기시간',['상위 15대, 막대를 눌러 비행편 보기','막대 구간에 마우스를 올리면 비행편과 대기 시간이 표시됩니다.'],
      holdRankingChart(this.doc,fleet,{segmentsFor:a=>a.hold_sorties??this.holdBreakdown.get(a.id),onPick:a=>this.drill({aircraft:a.id})})),
      this.card('기체별 운항 내역',['평균 대기는 대기 발생 편 기준','공중 대기와 출발 지연 별도 표시, 평균 대기는 대기 발생 편 기준'],
      this.table(['기체','계획 / 완료','운항 중','도착편 배정 인원','누적 공중 대기','대기 평균 / P95','평균 출발 지연','정시 도착률'],
      fleet.map(a=>[this.button(a.id,()=>this.drill({aircraft:a.id}),{class:'oa-text-button'}),`${a.planned} / ${a.completed}`,value(a.in_progress),
        value(a.transported_passengers),minutes(a.hold_total_s),`${minutes(a.hold.mean_s)} / ${minutes(a.hold.p95_s)}`,minutes(a.departure_delay.mean_s),percent(a.on_time_pct)]))));
  }
  async loadHoldBreakdowns(){
    // Older running servers omit hold_sorties. Use the existing read-only
    // aircraft filter until the compact summary is available after restart.
    if(!this.visible()||!this.window||this.tab!=='fleet'||!this.report?.available||this.holdBreakdownLoading)return;
    const fleet=[...this.report.aircraft].sort((a,b)=>b.hold_total_s-a.hold_total_s).slice(0,15);
    const targets=fleet.filter(a=>a.hold_total_s>0&&!Array.isArray(a.hold_sorties));
    if(!targets.length||Date.now()-this.holdBreakdownAt<30000)return;
    this.holdBreakdownAt=Date.now();this.holdBreakdownLoading=true;
    const version=this.version,scenario=this.report.meta.scenario_id,recording=this.recording;
    const results=new Map(),queue=[...targets];
    const worker=async()=>{
      while(queue.length){
        const aircraft=queue.shift();const segments=[];
        try{
          for(let page=1;page<=100;page++){
            const data=await this.get(`${BASE}/sorties?${this.query({aircraft:aircraft.id,status:'held',page_size:100,page})}`);
            if(data.meta.scenario_id!==scenario||version!==this.version||recording!==this.recording)return;
            segments.push(...data.rows.filter(r=>Number.isFinite(r.hold_s)&&r.hold_s>0).map(r=>({flight_id:r.flight_id,hold_s:r.hold_s})));
            if(page>=data.pages)break;
          }
          results.set(aircraft.id,segments);
        }catch{ /* Keep the last valid breakdown; a later refresh can retry. */ }
      }
    };
    try{
      await Promise.all(Array.from({length:Math.min(3,targets.length)},()=>worker()));
      if(this.visible()&&version===this.version&&recording===this.recording&&this.report?.meta.scenario_id===scenario){
        for(const [id,segments] of results)this.holdBreakdown.set(id,segments);
        if(this.window&&this.tab==='fleet')this.paintMain();
      }
    }finally{this.holdBreakdownLoading=false;}
  }
  openFailedFlight(id){
    this.choose('current');
    this.filters={...EMPTY_FILTERS(),status:'failed',query:id};
    this.selected=id;this.sortieData=null;this.formKey=null;
    this.open('sorties');
  }
  drill(filters,selected=null){
    this.history.push({tab:this.tab,filters:{...this.filters},selected:this.selected});
    if(this.history.length>8)this.history.shift();
    this.filters={...EMPTY_FILTERS(),...filters};this.selected=selected;this.sortieData=null;this.formKey=null;
    this.open('sorties',{preserveHistory:true});
  }
  renderSorties(){
    this.formKey=`${this.recording}/${this.report.meta.scenario_id}`;
    const field=(label,name,options)=>{
      const select=this.e('select',{name,'aria-label':label},...options.map(([id,text])=>this.e('option',{value:id,text})));
      select.value=this.filters[name];return this.e('label',{class:'oa-filter-label'},this.e('span',{text:label}),select);
    };
    this.form=this.e('form',{class:'oa-filter-form',onsubmit:event=>{event.preventDefault();
      for(const key of ['vertiport','aircraft','status','query'])this.filters[key]=this.form.querySelector(`[name=${key}]`).value;
      this.search.open=false;
      this.showFlightPage(1);}},
      field('버티포트','vertiport',[['','전체 버티포트'],...this.report.vertiports.map(p=>[p.id,p.name])]),
      field('기체','aircraft',[['','전체 기체'],...this.report.aircraft.map(a=>[a.id,a.id])]),
      field('상태','status',[['','전체 상태'],...Object.entries(STATES),['held','대기 발생']]),
      this.e('label',{class:'oa-filter-label'},this.e('span',{text:'검색'}),this.e('input',{name:'query',value:this.filters.query,placeholder:'편명, 기체, 버티포트',maxlength:100})),
      this.e('button',{type:'submit',text:'조회',class:'oa-primary'}),this.button('필터 초기화',()=>this.drill({})));
    this.rowsNode=this.e('div',{class:'oa-sortie-results',role:'status'});this.inspector=this.e('div',{class:'oa-inspector'});
    this.inspector.onkeydown=event=>{
      if(event.key!=='Escape'||event.defaultPrevented||!this.selected)return;
      event.preventDefault();event.stopPropagation();this.returnToFlights();
    };
    this.search=this.e('details',{class:'oa-search'},this.e('summary',{text:'비행편 검색'}),this.form);
    this.content.replaceChildren(this.search);
    if(this.filters.fato)this.content.append(this.note(`배정된 이착륙장 ${this.filters.fato}`));
    if(this.filters.decision_reason)this.content.append(this.note(`판단 사유: ${decisionText(this.filters.decision_reason)}`));
    if(this.filters.hour>=0)this.content.append(this.note(`${this.filters.hour}시 계획 또는 실제 착륙편`));
    if(this.filters.hold_hour>=0)this.content.append(this.note(`${this.filters.hold_hour}시 대기 지시가 기록된 편`));
    if(this.filters.delay_bin>=0)this.content.append(this.note(`도착 지연: ${this.report.delay_bins[this.filters.delay_bin]?.label}`));
    this.content.append(this.rowsNode,this.inspector);this.rowsNode.append(this.note('불러오는 중'));
    this.content.scrollTop=0;
  }
  showFlightPage(page){
    this.filters.page=page;
    this.selected=null;this.inspectRequest++;
    this.inspector.replaceChildren();this.rowsNode.replaceChildren(this.note('불러오는 중'));
    this.paintContext();void this.loadSorties();
  }
  async loadSorties(){
    if(!this.visible()||!this.window||this.tab!=='sorties'||!this.report?.available)return;
    const request=++this.request,version=this.version,scenario=this.report.meta.scenario_id;
    try{
      const data=await this.get(`${BASE}/sorties?${this.query(this.filters)}`);
      if(request!==this.request||version!==this.version||!this.visible()||!this.window||this.tab!=='sorties')return;
      if(data.meta.scenario_id!==scenario){void this.refresh();return;}
      this.sortieData=data;this.filters.page=data.page;this.paintRows();
      if(this.selected)await this.inspect(this.selected,!this.inspector.querySelector('.oa-return'));
    }catch{if(request===this.request&&this.rowsNode)this.rowsNode.replaceChildren(this.note('비행편 기록 수신 실패'));}
  }
  paintRows(){
    const data=this.sortieData;if(!data||!this.rowsNode)return;
    const focused=this.focusKey(this.rowsNode);
    const prev=this.button('이전',()=>this.showFlightPage(this.filters.page-1));
    const next=this.button('다음',()=>this.showFlightPage(this.filters.page+1));
    prev.disabled=data.page<=1;next.disabled=data.page>=data.pages;
    const list=this.table(['비행편 / 기체','구간','상태','계획 / 실제 출발','계획 / 실제 착륙','도착 지연','공중 대기','배정 인원'],data.rows.map(r=>[
      this.button(`${r.flight_id} (${r.aircraft_id})`,()=>void this.inspect(r.flight_id),
        {class:'oa-text-button','data-focus':r.flight_id,'aria-expanded':String(this.selected===r.flight_id)}),
      `${this.portName(r.origin)} → ${this.portName(r.destination)}`,STATES[r.status]||r.status,
      `${clock(r.planned_departure_s)} / ${clock(r.actual_departure_s)}`,`${clock(r.planned_arrival_s)} / ${clock(r.actual_arrival_s)}`,
      minutes(r.arrival_delta_s),minutes(r.hold_s),value(r.passengers)]),{stack:true});
    this.rowsNode.replaceChildren(this.heading(`총 ${value(data.total)}편`,data.pages>1?`${data.page} / ${data.pages} 페이지`:''),list);
    if(data.pages>1)this.rowsNode.append(this.e('div',{class:'oa-pagination'},prev,next));
    if(!data.rows.length)this.rowsNode.append(this.note('조건에 맞는 비행편 없음'));
    this.restoreFocus(this.rowsNode,focused);
  }
  eventList(events,main=false){
    return this.e('ol',{class:main?'oa-events oa-milestones':'oa-events'},...events.map(e=>{
      const energy=e.energy?`배터리 ${e.energy.soc_pct}% / 사용 ${e.energy.flight_used_kwh} kWh / 부족 ${e.energy.flight_deficit_kwh} kWh / 충전 입력 ${e.energy.flight_grid_kwh} kWh (추정)`:null;
      const details=[energy,decisionText(e.reason),e.fato,...(e.blockers||[]).map(b=>b.flight_id)].filter(Boolean).join(', ');
      return this.e('li',{},this.e('time',{text:clock(e.time_s)}),
        this.e('strong',{text:EVENT_NAMES[e.kind]||e.kind,title:e.kind}),this.e('span',{text:details}));
    }));
  }
  flightLog(events,previous){
    const details=this.e('details',{class:'oa-log'},this.e('summary',{text:`전체 기록 ${value(events.length)}건`}));
    // Build the long event list only on request. Keep its position while live data updates.
    const render=()=>{
      if(!details.open||details.querySelector('.oa-events'))return;
      details.append(this.eventList(events));
    };
    details.ontoggle=render;
    if(previous?.open){details.open=true;render();}
    return details;
  }
  returnToFlights(){
    const id=this.selected;
    this.inspectRequest++;this.selected=null;this.inspector.replaceChildren();
    const origin=[...this.rowsNode.querySelectorAll('.oa-text-button')].find(b=>b.getAttribute('data-focus')===id);
    origin?.setAttribute('aria-expanded','false');
    // The current flight can leave the filtered list as it lands.
    const target=origin??this.search.querySelector('summary');
    target?.focus?.({preventScroll:true});target?.scrollIntoView?.({block:'center'});
  }
  async inspect(id,focus=true){
    if(focus && id===this.selected && this.inspector.querySelector('.oa-return')){
      this.returnToFlights();return;
    }
    if(id!==this.selected)this.inspector.replaceChildren();
    this.selected=id;const request=++this.inspectRequest,version=this.version,scenario=this.report.meta.scenario_id;
    try{
      const data=await this.get(`${BASE}/sorties/${encodeURIComponent(id)}?${this.query()}`);
      if(request!==this.inspectRequest||version!==this.version||id!==this.selected||!this.visible()||!this.window||data.meta.scenario_id!==scenario)return;
      const r=data.row,previous=this.inspector.querySelector('.oa-log');
      const scroll=previous?.querySelector('.oa-events')?.scrollTop||0;
      const events=r.events||[],log=this.flightLog(events,previous);
      const failure=events.find(event=>event.kind==='pilot_failed');
      for(const button of this.rowsNode.querySelectorAll('.oa-text-button')){
        button.setAttribute('aria-expanded',String(button.getAttribute('data-focus')===id));
      }
      const focused=this.focusKey(this.inspector);
      const keepLogFocus=previous && previous.querySelector('summary')===previous.getRootNode?.().activeElement;
      this.inspector.replaceChildren(
        this.button('목록으로',()=>this.returnToFlights(),{class:'oa-return'}),
        this.heading(`${r.flight_id} (${r.aircraft_id})`,STATES[r.status]),
        this.note(`${this.portName(r.origin)} → ${this.portName(r.destination)}, 배정 인원 ${value(r.passengers)}명`),
        ...(failure?[this.e('p',{class:'oa-error oa-failure',text:
          [clock(failure.time_s),withCommas(failure.reason)||'비행 오류'].join(', ')})]:[]),
        this.table(['운항 시점','계획','실제','차이'],[
          ['주기장 출발',clock(r.planned_departure_s),clock(r.actual_departure_s),minutes(r.departure_delta_s)],
          ['착륙',clock(r.planned_arrival_s),clock(r.actual_arrival_s),minutes(r.arrival_delta_s)],
          ['주기장 도착',clock(r.planned_in_block_s),clock(r.actual_in_block_s),'—']],{stack:true}),
        this.note(`이착륙장 계획 → 배정: 출발 ${r.planned_departure_fato||'—'} → ${r.departure_fato||'—'}, 도착 ${r.planned_arrival_fato||'—'} → ${r.arrival_fato||'—'}`),
        Object.assign(this.note(`누적 공중 대기 ${minutes(r.hold_s)}`),{title:'음수는 예정보다 빠른 시각을 뜻합니다.'}),
        this.eventList(events.filter(event=>MILESTONES.has(event.kind)),true),log);
      if(log.open)log.querySelector('.oa-events').scrollTop=scroll;
      if(this.recording==='current')this.inspector.append(this.button('현재 기체 지도에서 보기',()=>this.onAircraft(r.aircraft_id),{class:'oa-locate'}));
      if(focus){
        this.content.scrollTop=0;
        this.inspector.setAttribute('tabindex','-1');
        this.inspector.focus?.({preventScroll:true});
        this.inspector.scrollIntoView?.({block:'start'});
      }else if(keepLogFocus)log.querySelector('summary')?.focus?.({preventScroll:true});
      else this.restoreFocus(this.inspector,focused);
    }catch{if(request===this.inspectRequest&&version===this.version&&id===this.selected&&this.inspector)this.inspector.replaceChildren(this.note('세부 기록 수신 실패'));}
  }
}
