import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {iconLabel} from '../../../../../platform/web/shell/icons.js';
import {PsuOperations} from './psu_operations.js';
import {PsuMonitor,regionStatus,regionalArrivals} from './psu_monitor.js';

export class PsuPanel {
  constructor({document=globalThis.document,api={},onOpen=()=>{},onFocus=()=>{},onFocusDeck=()=>{},onDecisions=null,deckView=null}={}){
    Object.assign(this,{document,api,onOpen,onFocus,onFocusDeck,onDecisions,deckView});
    this.deckId=null;this.collapsed=false;this.expanded=false;this.workspace='live';
    this.decks=null;this.decksError='';this.receivedAt=0;this.generation=0;
  }
  async readDecks(){
    if(this.disposed||this.decksBusy||typeof this.api.scenarioVertiports!=='function')return;
    const generation=this.generation;
    this.decksBusy=true;
    try{
      const data=await this.api.scenarioVertiports();
      if(generation!==this.generation)return;
      if(this.decks&&(!data||this.decks.source!==data.source||data.time_s<this.decks.time_s)){
        this.clearArea();
      }
      this.decks=data;this.decksError='';this.receivedAt=Date.now();
    }catch{if(generation===this.generation)this.decksError='수신 지연';}
    finally{if(generation===this.generation){this.decksBusy=false;this.update();}}
  }
  startDecks(){
    if(this.deckTimer||this.disposed||!this.api.scenarioVertiports)return;
    void this.readDecks();
    this.deckTimer=setInterval(()=>{
      if(this.document.hidden)return;
      if(this.decksBusy){if(!this.receivedAt||Date.now()-this.receivedAt>12000)this.update();}
      else void this.readDecks();
    },3000);
    this.deckTimer?.unref?.();
  }
  stopDecks(){
    clearInterval(this.deckTimer);this.deckTimer=null;
    this.generation++;this.decksBusy=false;
  }
  el(tag,props={},...children){return buildElement(this.document,tag,props,...children);}
  button(text,onclick,props={}){return this.el('button',{type:'button',text,onclick,...props});}
  render(body){
    this.side=body;body.textContent='';const e=this.el.bind(this);
    this.summary=e('div',{class:'psu-side-metrics'});
    this.deckTag=e('span',{class:'ops-tag'});this.decksNode=e('div',{class:'psu-side-hotspots'});
    this.sideNote=e('p',{class:'ops-note'});
    body.append(e('div',{class:'ops-workspace psu-summary'},
      iconLabel(this.document,this.button('',()=>this.open(),{class:'stakeholder-launch'}),'external','PSU 권역 모니터 열기'),
      e('div',{class:'psu-side-heading'},e('strong',{text:'운항 요약'}),this.deckTag),this.summary,
      e('section',{class:'psu-side-priority'},e('div',{class:'ops-heading'},e('strong',{text:'먼저 확인할 버티포트'}),e('span',{class:'ops-tag',text:'상위 3곳'})),this.decksNode),
      this.sideNote));
    this.startDecks();this.update();
  }
  renderWorkspace(host){
    if(this.console)this.close();
    this.deactivate();
    PsuPanel.prototype.open.call(this,'live',host);
  }
  deactivate(){
    this.side=null;
    if(this.workspaceHost)this.close();
    if(!this.console){this.stopDecks();this.deckView?.stop();}
  }
  get environment(){
    const env=this.api.environment?.();
    return env?.source&&this.decks?.source&&env.source!==this.decks.source?null:env;
  }
  get stale(){return Boolean(this.decksError||this.decks?.stale||(this.receivedAt&&Date.now()-this.receivedAt>12000));}
  get stamp(){
    const tag=this.decks?(this.decks.source==='physical'?'Physical ':'시뮬레이션 ')+(this.decks.clock??'—'):'운항 대기';
    return this.stale?'수신 지연 · '+tag:tag;
  }
  drawDecks(status=regionStatus(this.decks,this.environment)){
    if(!this.side)return;
    const e=this.el.bind(this),{ports,rows}=status;
    this.deckTag.textContent=this.stamp;
    this.summary.replaceChildren(...[['공중 대기',rows.filter(r=>r.wait==='air').length],
      ['지상 대기',rows.filter(r=>r.wait==='ground').length],['주의',rows.filter(r=>r.alert).length]].map(([text,n])=>
      e('div',{},e('strong',{text:this.decks?n:'—'}),e('span',{text}))));
    const top=ports.slice(0,3);
    this.decksNode.replaceChildren(...top.map(p=>{
      const row={vertiport_id:p.id};
      return e('button',{type:'button',class:'psu-side-port','aria-pressed':String(this.deckId===row.vertiport_id),
        onclick:()=>this.openDeck(row.vertiport_id)},e('strong',{text:p.name}),
        e('span',{text:p.wait?'대기 '+p.wait+'대':'운항 '+p.active+'대','data-waiting':String(p.wait>0)}));
    }));
    this.sideNote.textContent=this.stale?'수신 지연 · 마지막 확인 상태':this.decks?
      '운용 '+ports.length+'곳 · 대기 발생 '+ports.filter(p=>p.wait).length+'곳':'비행계획 수신 대기';
  }
  openDeck(id){
    // Selecting an already selected port keeps its schedule open; the explicit
    // "전체 버티포트" control is the way back to the network view.
    const next=id||null;
    this.deckId=next;
    if(next){
      const area=regionStatus(this.decks,this.environment).byId.get(next)?.area;
      if(area&&area!==this.area){this.area=area;this.monitor?.reset();}
    }
    if(this.side&&!this.console){
      const panel=this.open();
      if(panel&&panel!==this){panel.openDeck(next);this.drawDecks();return;}
    }
    if(this.operations){this.setWorkspace('detail',next?'schedule':'flow');}
    else if(this.deckView&&this.deckHost){if(next)void this.deckView.open(next);else this.deckView.close();}
    this.drawDecks();
    if(next)this.onFocusDeck(next);
  }
  showArrival(row){
    this.deckId=row.vertiport;
    this.operations.searchBox.value=this.operations.search='';this.operations.filter='all';
    this.setWorkspace('detail','flow');
    this.operations.page=Math.max(0,Math.floor(this.operations.arrivals().findIndex(r=>r.flight_id===row.flight_id)/this.operations.pageSize));
    this.operations.selectFlight(row.flight_id);
  }
  clearArea(){
    this.area=null;this.deckId=null;this.monitor?.reset();
    if(!this.operations)return;
    const view=this.operations;
    view.selected=null;view.page=0;view.filter='all';
    view.searchBox.value=view.search=view.portSearch.value=view.deckSearch='';
    view.setMode('flow');
  }
  paintAreas(areas){
    const groups=[...areas.values()].sort((a,b)=>a.name.localeCompare(b.name,'ko'));
    // Pick the busiest on first receipt only. Never move the operator to a
    // different region as queues grow or shrink under their pointer.
    if(!areas.has(this.area)&&this.decks&&groups.length){
      if(this.area)this.clearArea();
      this.area=groups.reduce((best,g)=>g.wait>best.wait||g.wait===best.wait&&g.rows.length>best.rows.length?g:best).name;
    }
    const chosen=this.area??groups[0]?.name;
    const key=JSON.stringify(groups.map(g=>g.name));
    if(this.areaKey!==key){
      this.areaKey=key;
      this.areaSelect.replaceChildren(...groups.map(({name})=>this.el('option',{value:name,text:name})));
    }
    groups.forEach((g,i)=>{
      const option=this.areaSelect.children[i];
      const text=this.decks?g.name+' · 대기 '+g.wait+'대':g.name;
      if(option.textContent!==text)option.textContent=text;
    });
    if(this.areaSelect.value!==chosen)this.areaSelect.value=chosen??'';
    this.areaBar.hidden=!groups.length;
    return areas.get(chosen);
  }
  update(){
    if(!this.console&&!this.side)return;
    const env=this.environment,status=regionStatus(this.decks,env);
    if(this.side)this.drawDecks(status);
    if(!this.console||this.collapsed)return;
    this.clock.textContent=this.stamp;
    this.clock.setAttribute('data-stale',String(this.stale));
    const area=this.paintAreas(status.areas);
    if(this.workspace==='live')this.monitor.update(this.decks,env,this.stale,area??status);
    else{
      const names=Object.fromEntries((env?.vertiports??[]).map(p=>[p.id,p.name??p.id]));
      this.operations.update(regionalArrivals(this.decks,area),{...names,...this.decks?.facilities},
        {deckId:this.deckId,error:this.decksError,receivedAt:this.receivedAt});
    }
  }
  open(workspace='live',host=null){
    if(!host)this.onOpen();
    this.collapsed=false;
    if(this.console){this.setWorkspace(workspace);this.foldState();return;}
    this.workspaceHost=host;
    const e=this.el.bind(this);
    this.clock=e('span',{class:'psu-clock'});
    this.areaKey=null;
    this.areaSelect=e('select',{'aria-label':'PSU 관제 권역',onchange:()=>{
      const name=this.areaSelect.value;
      if(this.area===name)return;
      this.clearArea();this.area=name;this.update();
    }});
    this.areaBar=e('label',{class:'psu-areas'},e('span',{text:'권역'}),this.areaSelect);
    this.foldButton=this.button('',()=>{this.collapsed=!this.collapsed;this.foldState();},{class:'ops-icon','aria-label':'PSU 컨트롤 접기','aria-expanded':'true'});
    this.foldButton.append(e('span',{class:'ops-chevron','aria-hidden':'true'}));
    this.monitor=new PsuMonitor({document:this.document,onFocus:this.onFocus,
      onDeck:id=>this.openDeck(id),onDetail:row=>this.showArrival(row)});
    this.liveHost=e('div',{class:'psu-live-workspace',role:'tabpanel','aria-label':'실제 운항 관제'});
    this.operations=new PsuOperations({document:this.document,deckView:this.deckView,
      scheduleApi:this.api.vertiportSchedule,onDeck:id=>this.openDeck(id),onFlight:row=>this.onFocus(row)});
    this.operations.render(this.liveHost);
    this.liveTab=this.button('권역 현황',()=>this.setWorkspace('live'),{role:'tab'});
    this.detailTab=this.button('접근·일정·데크',()=>this.setWorkspace('detail'),{role:'tab'});
    this.body=e('div',{class:'psu-console-content'},e('div',{class:'psu-workspace-nav'},this.areaBar,
      e('div',{class:'psu-workspace-tabs',role:'tablist','aria-label':'PSU 운영 영역'},this.liveTab,this.detailTab),
      this.clock,!host&&this.onDecisions?iconLabel(this.document,this.button('',()=>this.onDecisions(),{class:'psu-chart-link'}),'branch','의사결정 차트'):null),
      this.monitor.node,this.liveHost);
    this.expandButton=this.button('넓게 보기',()=>{this.expanded=!this.expanded;this.console.setAttribute('data-expanded',String(this.expanded));this.expandButton.textContent=this.expanded?'기본 크기':'넓게 보기';this.measure();},{class:'psu-size-button','aria-label':'PSU 화면 크기 전환'});
    this.console=e('section',{class:'ops-console psu-control','aria-label':'PSU 운영 컨트롤','data-expanded':String(this.expanded),...(host?{'data-embedded':'true'}:{})},
      e('header',{class:'ops-console-header stakeholder-console-header'},e('div',{},e('h2',{text:'PSU 모니터링'})),host?null:this.expandButton,host?null:this.foldButton,
        host?null:iconLabel(this.document,this.button('',()=>this.close(),{class:'ops-icon','aria-label':'PSU 컨트롤 닫기',title:'닫기'}),'close')),this.body);
    this.console.onkeydown=event=>{if(event.key==='Escape'&&!this.workspaceHost){event.stopPropagation();this.collapsed=true;this.foldState();}};
    (host??this.document.body).append(this.console);if(!host)this.document.body.setAttribute('data-psu-console','true');
    const Observer=this.document.defaultView?.ResizeObserver;if(Observer&&!host){this.observer=new Observer(()=>this.measure());this.observer.observe(this.console);}
    this.setWorkspace(workspace);this.startDecks();
  }
  setWorkspace(workspace,mode=null){
    const live=workspace!=='detail';
    this.workspace=live?'live':'detail';
    if(!this.console)return;
    this.liveHost.hidden=this.liveHost.inert=live;
    this.monitor.node.hidden=this.monitor.node.inert=!live;
    this.liveTab.setAttribute('aria-selected',String(live));this.detailTab.setAttribute('aria-selected',String(!live));
    if(live){
      this.operations.setMode('flow');
    }else{
      if(!mode)this.deckId=this.monitor.portId||null;
      this.operations.mode=mode??'flow';
    }
    this.update();this.measure();
  }
  foldState(){
    this.body.hidden=this.body.inert=this.collapsed;
    this.foldButton.setAttribute('aria-expanded',String(!this.collapsed));
    this.foldButton.setAttribute('aria-label',this.collapsed?'PSU 컨트롤 펼치기':'PSU 컨트롤 접기');
    if(this.collapsed){this.operations.setMode('flow');if(!this.side)this.stopDecks();}
    else{this.startDecks();this.update();}
    this.measure();
  }
  measure(){if(this.workspaceHost)return;this.document.body.style?.setProperty?.('--psu-console-height',`${(this.console?.getBoundingClientRect?.().height??0)+10}px`);}
  close(){
    this.observer?.disconnect();this.monitor?.destroy();this.monitor=null;
    this.operations?.destroy();this.operations=null;this.console?.remove();this.console=null;
    if(!this.side)this.stopDecks();
    if(!this.workspaceHost){
      this.document.body.removeAttribute('data-psu-console');
      this.document.body.style?.removeProperty?.('--psu-console-height');
    }
    this.workspaceHost=null;
  }
  destroy(){
    this.disposed=true;this.side=null;
    if(!this.operations)this.deckView?.destroy();
    this.close();
  }
}
