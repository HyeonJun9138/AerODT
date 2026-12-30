import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {iconLabel} from '../../../../../platform/web/shell/icons.js';
import {busy,button,enable} from '../../../../../platform/web/design_system/parts.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';
import {layoutView} from '../../../../../platform/web/vertiport_layout_view.js';
import {groundRouteLegend,routeMotionEnabled} from '../../../../../platform/web/vertiport_ground_routes.js';
import {carrierCard,RESOURCE_NAMES,STATUS,resourcesOf} from '../../../../../platform/web/vertiport_operations.js';
import {VertiportSchedule} from './vertiport_schedule.js';
// How many times, and from what delay, the list is asked for again after it
// failed to arrive: 1.5 s, 3 s, 6 s, 12 s covers a server restart.
export const LIST_RETRIES=4,LIST_RETRY_MS=1500;
import {boardFrom,describeMovement,movementsOf,occupancyCounts,occupancyFrom} from '../../../../../platform/web/vertiport_occupancy.js';
import {describePilotDecision} from './pilot_decision.js';
export class VertiportPanel {
  constructor({document=globalThis.document,host=document.body,api={},carrierFocus,selectInView=()=>null,onFocus=()=>{},onFocusAircraft=()=>{},onOpen=()=>{},now=()=>Date.now(),listRetryMs=LIST_RETRY_MS}={}) {
    Object.assign(this,{document,host,api,carrierFocus,selectInView,onFocus,onFocusAircraft,onOpen,now,listRetryMs});
    this.records=[];this.selectedId=null;this.generation=0;this.dead=false;this.expanded=false;
    this.live=null;this.schedule=null;this.reading=null;
  }
  el(tag,props={},...children){return buildElement(this.document,tag,props,...children);}
  button(label,action,props={}){return this.el('button',{type:'button',text:label,onclick:action,...props});}
  get record(){return this.records.find(r=>r.id===this.selectedId);}
  get occupancy(){
    return this.live&&this.record?occupancyFrom(this.live,resourcesOf(this.record)):null;
  }
  get liveSource(){
    const state=this.live??this.schedule;
    if(!state?.clock)return this.reading?'수신 중':'미연결';
    return (state.source==='physical'?'Physical ':'시뮬레이션 ')+state.clock+(state.stale?', 수신 지연':'');
  }
  // Both snapshots are read for the same deck. A new selection invalidates
  // both promises, even if the first request returns after the second one.
  async readLive(){
    const id=this.selectedId;
    if(this.dead||!id||this.reading||!this.record)return;
    const request=this.reading={};
    const plan=this.info||this.console;
    const [deck,schedule]=await Promise.allSettled([
      Promise.resolve().then(()=>this.api.scenarioVertiport?.(id)),
      plan?Promise.resolve().then(()=>this.api.vertiportSchedule?.(id)):null,
    ]);
    if(this.dead||request!==this.reading||id!==this.selectedId)return;
    this.reading=null;
    this.live=deck.value?.vertiport_id===id?deck.value:null;
    this.schedule=schedule.value?.vertiport_id===id?schedule.value:null;
    this.scheduleError=schedule.status==='rejected';
    this.updateLive();
  }
  // `pressed`: opened by a press on the map, on a vertiport that is in view.
  async showInfo(id,{pressed=false}={}){
    this.closeInfo();
    const token=this.infoToken=(this.infoToken??0)+1;
    this.info=this.el('section',{class:'vp-selection-info',role:'dialog','aria-label':'버티포트 실시간 정보'});
    this.infoBody=this.el('div',{class:'vp-selection-body'});
    this.info.append(this.el('header',{},this.el('strong',{text:'버티포트 정보'}),
      iconLabel(this.document,this.button('',()=>this.closeInfo(),{'aria-label':'버티포트 정보 닫기',title:'닫기','data-sound':'ui.close'}),'close')),this.infoBody);
    this.host.append(this.info);
    this.selectDeck(id);
    this.infoBody.append(this.el('p',{class:'vp-note',text:'불러오는 중'}));
    this.start();
    await this.refresh();
    if(token!==this.infoToken||!this.info)return;
    if(this.record?.id===id)this.onFocus(this.record,{pressed});
  }
  closeInfo(){
    this.infoToken=(this.infoToken??0)+1;
    if(!this.info)return;
    this.carrierFocus?.releaseCarrier(this);
    this.info.remove();this.info=null;this.infoBody=null;this.monitor?.schedule.dispose();this.monitor=null;
    this.stopIfIdle();
  }
  render(body){
    this.side=body;this.drawSide();this.start();this.ready=this.refresh();
  }
  renderWorkspace(host){
    this.deactivate();this.workspaceHost=host;
    host.replaceChildren(this.el('p',{class:'vp-note',text:'불러오는 중'}));
    this.start();this.ready=this.refresh();return this.ready;
  }
  deactivate(){
    this.side=null;
    if(this.workspaceHost){this.workspaceHost=null;this.close();}
    this.stopIfIdle();
  }
  stopIfIdle(){
    if(this.info||this.console||this.side||this.workspaceHost)return;
    this.generation++;this.reading=null;
    clearTimeout(this.retryTimer);this.retryTimer=null;
    clearInterval(this.liveTimer);this.liveTimer=null;
  }
  start(){
    if(this.liveTimer)return;
    this.liveTimer=setInterval(()=>{
      if(this.dead||this.document.hidden||(!this.side?.isConnected&&!this.console&&!this.info))return;
      void this.readLive();
    },3000);
    this.liveTimer?.unref?.();
  }
  async refresh(){
    const generation=++this.generation;this.error='';this.reading=null;
    clearTimeout(this.retryTimer);this.retryTimer=null;
    let result;
    try{result=await this.api.list?.();}catch{
      if(this.dead||generation!==this.generation)return;
      const retry=(this.retries=(this.retries??0)+1)<=LIST_RETRIES;
      this.error=retry?'버티포트 목록 수신 실패, 재시도 중':'버티포트 목록 수신 실패';
      this.drawSide();
      (this.infoBody??this.workspaceHost)?.replaceChildren(this.el('p',{class:'vp-note',text:this.error}));
      if(retry)this.retryTimer=setTimeout(()=>{
        this.retryTimer=null;
        if(!this.dead&&(this.side||this.console||this.workspaceHost||this.info)&&generation===this.generation)void this.refresh();
      },this.listRetryMs*2**(this.retries-1));
      return;
    }
    if(this.dead||generation!==this.generation)return;
    this.records=(result?.vertiports??[]).filter(r=>r.id&&r.layout);
    this.retries=0;
    if(!this.record&&!this.info)this.selectDeck(this.records[0]?.id??null);
    this.drawSide();
    if(this.info){
      if(this.record)this.mountMonitor(this.infoBody);
      else this.infoBody.replaceChildren(this.el('p',{class:'vp-note',text:'버티포트 정보 없음'}));
    }
    if(this.console||this.workspaceHost)this.drawConsole();
    await this.readLive();
  }
  selectDeck(id){
    if(this.selectedId!==id)this.carrierFocus?.releaseCarrier(this);
    this.selectedId=id;this.notice='';this.selectedResource=null;
    this.reading=null;this.live=null;this.schedule=null;this.scheduleError=false;
  }
  choose(id){
    if(!this.records.some(r=>r.id===id))return;
    this.selectDeck(id);this.drawSide();
    if(this.console)this.drawConsole();
    if(this.info)this.mountMonitor(this.infoBody);
    return this.readLive();
  }
  chooseView(){const result=this.selectInView(this.records);if(result)this.choose(typeof result==='string'?result:result.id);
    else{this.notice='시야 안에 버티포트 없음';this.drawSide();}}
  drawSide(){
    if(!this.side)return;const e=this.el.bind(this);this.side.textContent='';
    const root=e('div',{class:'vp-workspace'});this.side.append(root);
    const select=e('select',{id:'vp-select','aria-label':'관리 버티포트',onchange:event=>this.choose(event.target.value)},
      ...this.records.map(r=>e('option',{value:r.id,...(r.id===this.selectedId?{selected:''}:{}),text:r.name??r.id})));
    // The window it opens is 버티포트 운영; what is in it is said on hover over the button.
    root.append(iconLabel(this.document,this.button('',()=>this.open(),{class:'stakeholder-launch',title:'지상 현황과 운항 일정',...(this.record?{}:{disabled:''})}),'external','버티포트 운영 열기'),e('label',{class:'vp-label',for:'vp-select',text:'관리 버티포트'}),select,
      e('div',{class:'vp-actions'},this.button('시점 내 버티포트 선택',()=>this.chooseView()),iconLabel(this.document,this.button('',()=>void this.refresh(),{'aria-label':'버티포트 목록 새로고침',title:'버티포트 목록 새로고침'}),'rotate_right')));
    if(this.error)root.append(e('p',{role:'alert',class:'vp-warning',text:this.error}));
    if(this.notice)root.append(e('p',{role:'status',class:'vp-note',title:'지도를 이동하거나 목록에서 선택',text:this.notice}));
    if(!this.record){root.append(e('p',{class:'vp-note',...(this.records.length?{text:'버티포트 미선택'}:{title:'운용 환경에서 배치',text:'저장된 버티포트 없음'})}));return;}
    root.append(e('div',{class:'stakeholder-summary-heading'},e('strong',{text:'시설 운항 요약'}),
      this.sideClock=e('span',{class:'ops-tag'})),this.button('지도에서 보기',()=>this.onFocus(this.record),{class:'stakeholder-side-link'}),this.terminalButton(this.record));
    this.sideLayout=e('div');root.append(this.sideLayout);this.updateLive();
  }
  get groundMovements(){return this.live?movementsOf(this.live):[];}
  get routeAnimation(){return routeMotionEnabled(this.document,this.routeMotion);}
  routeLegend(){
    return groundRouteLegend(this.document,resourcesOf(this.record),this.groundMovements,
      {motion:this.routeAnimation,onMotion:value=>{this.routeMotion=value;this.updateLive();}});
  }
  diagram(control){
    return layoutView(this.document,this.record,resourcesOf(this.record),[],{},this.now(),{
      carriers:this.live?.stale?null:this.live?.carriers?.units,control,
      demo:false,selected:this.selectedResource,states:this.occupancy,movements:this.groundMovements,
      motion:this.routeAnimation,onSelect:key=>{
        this.selectedResource=this.selectedResource===key?null:key;
        this.updateLive();
      }});
  }
  // Into the terminal building, the same button as on the card of a vertiport (port_board.js).
  terminalButton(port){
    if(!this.api.visitTerminal||!port?.layout?.terminal?.plan)return null;
    const node=button(this.document,{label:'실내 보기',icon:'building',kind:'soft',press:async()=>{
      busy(node,true);try{await this.api.visitTerminal(port.id);}finally{busy(node,false);}
    }}),held=this.api.terminalHeld?.();
    if(held)enable(node,false,held);
    return node;
  }
  mountMonitor(host){
    const e=this.el.bind(this),port=this.record;
    this.monitor?.schedule.dispose();
    const schedule=new VertiportSchedule(this);
    const clock=e('span',{class:'vp-sim-clock'}),stats=e('div',{class:'vp-metrics'});
    const deck=e('div',{class:'vp-surface'}),detail=e('div',{class:'vp-resource-summary'});
    const ground=e('div',{class:'vp-ground-extra'});
    const queue=this.scenarioDeck?e('details',{class:'stakeholder-detail-section'},
      e('summary',{text:'대기 상세와 FATO 예약'})):null;
    if(queue)this.scenarioDeck.renderSnapshot(queue,this.live);
    const legend=e('div',{class:'vp-legend'},...['free','occupied','reserved','closed'].map(state=>
      e('span',{'data-state':state,text:STATUS[state]})));
    const title=e('div',{class:'vp-monitor-title'},
      e('strong',{text:port.name??port.id}),e('span',{class:'vp-code',text:port.id}),clock,this.terminalButton(port));
    const activeBoard=e('div');
    const carriers=e('div');
    const details=e('details',{class:'vp-active-detail'},e('summary',{text:'실시간 운항 상세'}),activeBoard,ground,queue);
    details.ontoggle=()=>{if(details.open)this.updateLive();};
    const surface=e('section',{class:'vp-ground-column','aria-label':'지상 모니터링'},
      e('div',{class:'vp-map-head'},e('strong',{text:'지상 현황'}),legend),stats,
      e('div',{class:'vp-map'},deck,detail),carriers,details);
    const root=e('div',{class:'vp-monitor'},title,schedule.node,surface);
    this.monitor={root,clock,stats,deck,detail,ground,schedule,queue,details,activeBoard,carriers};
    host.replaceChildren(root);this.updateLive();
  }
  updateLive(){
    if(!this.record)return;
    const e=this.el.bind(this),live=this.live;
    const waiting=live?.holding?.length??0;
    const moving=this.groundMovements.filter(m=>m.taxiing!==false&&['gate_in','gate_out'].includes(m.phase)).length;
    if(this.side&&this.sideLayout){
      this.sideClock.textContent=this.liveSource;
      this.sideLayout.replaceChildren(e('div',{class:'stakeholder-metrics'},...[
        ['주기',live?.standing?.length??0],['지상 이동',moving],['착륙 대기',waiting]].map(([label,n])=>
        e('div',{},e('strong',{text:live?n:'—'}),e('span',{text:label})))));
    }
    if(this.consoleClock)this.consoleClock.textContent=this.liveSource;
    if(!this.monitor)return;
    const {clock,stats,deck,detail,ground,schedule,queue}=this.monitor;
    const slot=this.monitor.carriers;
    const scroll=slot?.querySelector('.vp-carrier-list')?.scrollTop;
    const control=this.carrierFocus?.carrierControls(this,this.record,live,()=>this.updateLive());
    const focusedUnit=this.document.activeElement?.getAttribute?.('data-equipment');
    const fromRows=Boolean(focusedUnit&&slot?.contains?.(this.document.activeElement));
    slot?.replaceChildren(carrierCard(e,this.record,live,control));
    const list=slot?.querySelector('.vp-carrier-list');
    if(scroll && list)list.scrollTop=scroll;
    clock.textContent=this.liveSource;
    clock.setAttribute('data-online',String(Boolean(live&&!live.stale)));
    const resources=resourcesOf(this.record),states=this.occupancy;
    const counts=states?occupancyCounts(states,resources):{};
    const ratio=kind=>{
      const row=counts[kind];
      return (row?.known?row.busy:'—')+' / '+(row?.total??resources.filter(r=>r.kind===kind).length);
    };
    stats.replaceChildren(...[['주기장',ratio('gate')],['FATO',ratio('fato')],
      ['지상 이동',live?moving+'대':'—'],['착륙 대기',live?waiting+'대':'—']].map(([label,value])=>
      e('div',{},e('span',{text:label}),e('strong',{text:value}))));
    const active=this.document.activeElement;
    const focused=active?[...deck.querySelectorAll('.vp-resource')].indexOf(active):-1;
    deck.replaceChildren(this.diagram(control));
    if(focusedUnit&&(fromRows||active?.classList?.contains('vp-carrier-pin'))){
      [...(fromRows?slot:deck).querySelectorAll('[data-equipment]')].find(n=>n.getAttribute('data-equipment')===focusedUnit)?.focus?.({preventScroll:true});
    }
    if(focused>=0)deck.querySelectorAll('.vp-resource')[focused]?.focus?.({preventScroll:true});
    const resource=resources.find(r=>r.key===this.selectedResource);
    detail.hidden=!resource;
    if(resource){
      const state=states?.get(resource.key);
      detail.textContent=[RESOURCE_NAMES[resource.kind]+' '+resource.id,STATUS[state?.state??'unknown'],
        ...(state?.occupants??[]),state?.activity,state?.reason].filter(Boolean).join(', ');
    }
    schedule.paint();
    const {details,activeBoard}=this.monitor;
    details.hidden=!live;
    if(!live||!details.open)return;
    if(!activeBoard.contains?.(active))this.fillLiveBoard(activeBoard);
    if(queue){
      queue.hidden=!live;
      if(!queue.hidden)this.scenarioDeck.updateSnapshot(live);
    }
    ground.hidden=!this.groundMovements.length;
    if(!ground.hidden){
      const toggle=active?.matches?.('.vp-route-motion');
      ground.replaceChildren(this.routeLegend(),...this.groundCard());
      if(toggle)ground.querySelector('.vp-route-motion')?.focus?.({preventScroll:true});
    }
  }
  groundCard(){
    if(!this.live)return [];
    const e=this.el.bind(this),moves=movementsOf(this.live);
    const list=e('div',{class:'vp-ground'});
    if(!moves.length)list.append(e('p',{class:'vp-note',text:'지상 이동 기체 없음'}));
    for(const move of moves){
      const decision=describePilotDecision({state:move}),ground=decision.source==='버티포트 지상 통제';
      list.append(e('div',{class:'vp-move','data-phase':move.phase,'data-direction':move.direction},
        e('strong',{text:move.flight_id??move.aircraft_id}),
        e('span',{class:'vp-move-path',text:move.from&&move.to&&move.from!==move.to?`${move.from} → ${move.to}`:(move.to??move.from??'—')}),
        e('small',{title:describeMovement(move),text:this.moveLabel(move)}),
        ...(ground?[e('small',{class:'vp-note',text:[decision.reason,
          ...decision.fields.filter(field=>['blocked_by','planned_stand','assigned_stand','gate_reason'].includes(field.key))
            .map(field=>`${field.label}: ${field.value}`)].join(', ')})]:
          move.phase==='gate_in'&&move.gate_assignment?.reason?[e('small',{class:'vp-note',text:move.gate_assignment.reason})]:[])));
    }
    return [e('div',{class:'vp-card-head vp-ground-head'},e('strong',{text:'지상 이동'}),
      e('span',{class:'vp-source',text:`${moves.length}대, ${this.live.clock}`})),list];
  }
  moveLabel(move){
    const decision=describePilotDecision({state:move});
    if(decision.source==='버티포트 지상 통제')return decision.title;
    return {gate_out:'유도로 이동',takeoff:'이륙',landing:'착륙',gate_in:'유도로 이동',charge:'충전'}[move.phase]??move.phase;
  }
  fillLiveBoard(host){
    const e=this.el.bind(this),old=host.querySelector?.('.vp-board-scroll')?.scrollTop??0;
    const rows=boardFrom(this.live);
    const table=e('table',{class:'vp-board vp-board-live'},e('thead',{},e('tr',{},...['편명','기체','출/도착','배정','상태'].map(t=>e('th',{text:t})))),
      e('tbody',{},...rows.map(row=>e('tr',{class:'vp-focus-row',tabindex:'0',role:'button',
        'aria-label':`${row.aircraft??row.callsign} 기체로 이동`,
        onclick:()=>this.onFocusAircraft(row.aircraft),
        onkeydown:event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();this.onFocusAircraft(row.aircraft);}},},
        e('td',{class:'vp-mono',title:row.callsign,text:row.callsign}),
        e('td',{class:'vp-mono',title:row.aircraft,text:row.aircraft}),
        e('td',{title:`${row.direction==='arrival'?'도착':'출발'} ${row.counterpart??'—'}`,
          text:`${row.direction==='arrival'?'↘':'↗'} ${row.counterpart??'—'}`}),
        e('td',{text:row.planned_stand&&row.planned_stand!==row.stand?`${row.planned_stand} → ${row.stand??'미확보'}`:row.stand??'—',
          title:`계획 주기장 ${row.planned_stand??'미제공'} / 배정 주기장 ${row.stand??'미확보'}${row.gate_reason?`, ${row.gate_reason}`:''}`}),
        e('td',{'data-warning':String(row.holding||row.ground_waiting),
          title:row.reason?[row.reason,row.blocked_by?`통과 대기 기체: ${row.blocked_by}`:''].filter(Boolean).join(', ')
            :row.holding?`PSU 대기 ${Math.round(row.hold_seconds)}초`:row.status,text:row.status})))));
    const scroll=e('div',{class:'vp-board-scroll',tabindex:'0','aria-label':'재생 중인 비행계획의 도착과 출발'},table);
    host.replaceChildren(e('section',{class:'vp-card'},
      e('div',{class:'vp-card-head'},e('strong',{text:'도착과 출발'}),e('span',{class:'vp-source',text:this.liveSource})),
      rows.length?scroll:e('p',{class:'vp-note',text:'오가는 기체 없음'})));
    scroll.scrollTop=old;
  }
  // The workspace window this console is handed to is heard closing from its title bar, but it is handed over
  // already in sight (window_workspace.js manage), which the workspace takes for nothing new: its opening is
  // asked for here. Asked twice, it is still heard once (shell/sound/interface_sound.js). A console already
  // open comes here again only to be redrawn (a resource chosen on its layout), and that is not an opening.
  open(){
    if(!this.record)return;
    const fresh=!this.console;
    this.closeInfo();this.onOpen();this.collapsed=false;this.drawConsole();this.start();void this.readLive();
    if(fresh)soundCue('ui.open',{reason:'window'},this.document);
  }
  close(){this.carrierFocus?.releaseCarrier(this);this.scenarioDeck?.destroy();this.monitor?.schedule.dispose();this.monitor=null;this.observer?.disconnect();this.console?.remove();this.console=null;this.stopIfIdle();this.document.body?.removeAttribute('data-vp-console');this.document.body?.style?.removeProperty?.('--vp-console-height');this.side?.querySelector?.('.stakeholder-launch')?.focus?.();}
  fold(){this.collapsed=!this.collapsed;this.console.setAttribute('data-collapsed',String(this.collapsed));this.consoleBody.hidden=this.collapsed;this.consoleBody.inert=this.collapsed;this.foldButton.setAttribute('aria-expanded',String(!this.collapsed));this.foldButton.setAttribute('aria-label',this.collapsed?'버티포트 컨트롤 펼치기':'버티포트 컨트롤 접기');this.foldButton.focus?.();this.updateLive();this.measure();}
  measure(){if(this.workspaceHost)return;const height=this.console?.getBoundingClientRect?.().height??0;this.document.body?.style?.setProperty?.('--vp-console-height',`${height+10}px`);}
  drawConsole(){
    if(!this.record){this.close();if(this.workspaceHost)this.workspaceHost.replaceChildren(this.el('p',{class:'vp-note',title:this.error?undefined:'운용 환경에서 배치',text:this.error||'저장된 버티포트 없음'}));return;}
    const e=this.el.bind(this);this.observer?.disconnect();this.console?.remove();
    this.console=e('section',{class:'vp-console stakeholder-console','aria-label':'버티포트 운영 컨트롤','data-expanded':String(this.expanded),'data-collapsed':String(Boolean(this.collapsed)),...(this.workspaceHost?{'data-embedded':'true'}:{})});
    if(!this.workspaceHost)this.document.body?.setAttribute('data-vp-console','true');
    this.consoleClock=e('span',{class:'vp-console-clock'});
    this.foldButton=this.button('',()=>this.fold(),{class:'vp-fold','aria-label':this.collapsed?'버티포트 컨트롤 펼치기':'버티포트 컨트롤 접기','aria-expanded':String(!this.collapsed)});
    this.foldButton.append(this.el('span',{'aria-hidden':'true',class:'vp-chevron'}));
    this.expandButton=this.button(this.expanded?'기본 크기':'넓게 보기',()=>{this.expanded=!this.expanded;this.console.setAttribute('data-expanded',String(this.expanded));this.expandButton.textContent=this.expanded?'기본 크기':'넓게 보기';this.measure();},{class:'stakeholder-size-button','aria-label':'버티포트 화면 크기 전환'});
    const selector=this.workspaceHost?e('select',{'aria-label':'관리 버티포트',value:this.selectedId,onchange:event=>this.choose(event.target.value)},
      ...this.records.map(r=>e('option',{value:r.id,...(r.id===this.selectedId?{selected:''}:{}),text:r.name??r.id}))):null;
    this.console.append(e('header',{class:'vp-console-header stakeholder-console-header'},e('div',{},e('h2',{text:'버티포트 운영'})),selector,this.consoleClock,this.workspaceHost?null:this.expandButton,
      this.workspaceHost?null:this.foldButton,this.workspaceHost?null:iconLabel(this.document,this.button('',()=>this.close(),{'aria-label':'버티포트 컨트롤 닫기',title:'닫기',class:'vp-close'}),'close')));
    this.consoleBody=e('div',{class:'vp-console-body vp-operations-body'});
    this.consoleBody.hidden=Boolean(this.collapsed);this.consoleBody.inert=Boolean(this.collapsed);
    this.console.append(this.consoleBody);if(this.workspaceHost)this.workspaceHost.replaceChildren(this.console);else this.host.append(this.console);
    this.console.onkeydown=event=>{if(event.key==='Escape'&&!this.workspaceHost){event.stopPropagation();if(!this.collapsed)this.fold();else this.close();}};
    this.mountMonitor(this.consoleBody);
    const Observer=this.document.defaultView?.ResizeObserver;if(Observer&&!this.workspaceHost){this.observer=new Observer(()=>this.measure());this.observer.observe(this.console);}this.measure();
  }
  destroy(){
    this.dead=true;this.closeInfo();this.deactivate();this.close();this.stopIfIdle();
  }
}
