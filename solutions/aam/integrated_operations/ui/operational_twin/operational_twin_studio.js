// OperationalTwin's first mode: the link to an operations source, and the twinning
// module at work on what arrives.
//
// The connection view is the architecture's own picture, cut down to what exists: the
// source on the operations side (운용 현장), the three things it sends, and the P2D
// interface, the twinning module and the current state in the digital twin. The picture is
// the page's scene (DESIGN.md "바깥과 안"): it stands on the page's ground, and each block is a
// button whose detail floats at the right (shell/scene_panels.js). Which view, and where the
// link stands, are in the frame's one bar. The twinning view is laid out on the ground.
// The Twin's reception itself is the existing Physical UAM input (GET /api/live/uam).
// This page reads it once a second while it is on screen and holds no state of its own.
import {StudioKit} from '../studio_kit.js';
import {missionStage} from '../../../../../platform/web/entity_details.js';
import {ScenePanels} from '../../../../../platform/web/shell/scene_panels.js';
import {BLOCKS,DEFAULT_PORT,DOMAINS,FLOWS,LINK_TONES,SENDER_KIT,aircraftRows,blockTitle,currentState,linkLine,linkState,operationsReported,packetRate,
  sensorName,sourceParts,sourceUrl,twinningStages} from './link_model.js';

const STYLE=new URL('./operational_twin.css',import.meta.url).href;
const KIT=new URL('./sender_kit/',import.meta.url).href;
const POLL_MS=1000;
const VIEWS=[['link','연결'],['twinning','트위닝']];

function loadStyle(document){
  const head=document.head,present=head.querySelector('link[data-operational-twin-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-operational-twin-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}
const seconds=value=>Number.isFinite(value)?`${value.toFixed(2)} s`:'—';
// On a phone held upright the detail panel is a sheet along the foot of the page (shell/scene_panels.js sheet()): the
// picture's place is marked while it is (data-sheet), with how much of it the sheet covers, from its foot up to the
// sheet's top, in a property of its own.
function watchSheet(window,panels,scene,name){
  const Observer=window?.ResizeObserver;if(!Observer||!panels?.root||!scene?.style)return null;
  const measure=()=>{
    const sheet=panels.sheet(),cover=sheet?Math.max(0,Math.round(scene.getBoundingClientRect().bottom-panels.root.getBoundingClientRect().top)):0;
    if(scene.dataset.sheet!==String(sheet))scene.dataset.sheet=String(sheet);
    scene.style.setProperty(name,`${cover}px`);
  };
  const watch=new Observer(measure);watch.observe(panels.root);watch.observe(scene);
  return watch;
}

export class OperationalTwinStudio extends StudioKit{
  constructor({document=globalThis.document,window=document?.defaultView,host,fetch=(...args)=>globalThis.fetch(...args),style=loadStyle,
    now=()=>globalThis.performance.now(),setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}={}){
    super();
    Object.assign(this,{document,window,host,fetch,style,now,setTimer,clearTimer});
    this.active=false;this.timer=null;this.generation=0;this.report=null;this.reportAt=null;this.rate=null;this.failed=false;
    this.view='link';this.node='source';this.pending=false;this.notice='';this.followLink=false;
    this.picked=null;this.detail=null;this.live={};
    this.onVisible=()=>{if(this.active&&!this.document.hidden)this.schedule(0);};
  }
  async start(){
    await this.style(this.document);
    this.build();this.activate();
    return this;
  }
  activate(){
    if(this.active||!this.root)return;
    this.active=true;this.document.addEventListener?.('visibilitychange',this.onVisible);
    this.schedule(0);
  }
  deactivate(){
    this.active=false;this.generation++;
    if(this.timer!==null)this.clearTimer(this.timer);
    this.timer=null;this.document.removeEventListener?.('visibilitychange',this.onVisible);
  }
  destroy(){this.deactivate();this.sheetWatch?.disconnect();this.sheetWatch=null;this.panels?.destroy();this.panels=null;
    for(const node of this.frameNodes??[])node.remove?.();this.frameNodes=[];this.root?.remove();this.root=null;}
  schedule(ms){
    if(this.timer!==null)this.clearTimer(this.timer);
    this.timer=this.setTimer(()=>{this.timer=null;void this.poll();},ms);
  }
  async call(path,{method='GET',body}={}){
    const response=await this.fetch(path,{method,cache:'no-store',headers:body?{'Content-Type':'application/json'}:{},
      ...(body?{body:JSON.stringify(body)}:{}),signal:globalThis.AbortSignal?.timeout?.(5000)});
    let value=null;
    try{value=await response.json();}catch{/* an answer without a body is still an answer */}
    if(!response.ok){
      const error=new Error(value?.message??(value?.error==='local_only'?'이 PC의 화면에서만 변경 가능':'요청 처리 실패'));
      error.status=response.status;throw error;
    }
    return value;
  }
  async poll(){
    if(!this.active||this.document.hidden)return;
    const generation=this.generation;
    try{
      const report=await this.call('/api/live/uam');
      if(generation!==this.generation)return;
      this.failed=false;this.take(report);
      if(this.picked&&this.view==='twinning')await this.readDetail(generation);
    }catch{
      if(generation!==this.generation)return;
      this.failed=true;this.paint();
    }
    if(generation===this.generation&&this.active)this.schedule(POLL_MS);
  }
  take(report){
    const at=this.now();
    if(this.report&&this.reportAt!==null){
      const rate=packetRate(this.report,report,(at-this.reportAt)/1000);
      // A source that changed starts its count over; the rate is unknown until the next reading.
      this.rate=this.report.source_url===report.source_url?rate:null;
    }
    this.report=report;this.reportAt=at;
    // Having asked for a link, the operator is taken to what it brings as soon as it brings it.
    if(this.followLink&&linkState(report).level==='receiving'){this.followLink=false;this.show('twinning');return;}
    this.paint();
  }
  async readDetail(generation){
    try{
      const detail=await this.call(`/api/live/uam/${encodeURIComponent(this.picked)}`);
      if(generation!==this.generation)return;
      this.detail=detail;
    }catch{if(generation===this.generation)this.detail=null;}
    this.paintDetail();
  }

  // ---- frame
  // The picture fills the page (DESIGN.md "바깥과 안"). The two views stand beside the frame's title; the detail panel's
  // button and where the link stands at the bar's end. The chosen block's detail floats at the picture's right
  // (shell/scene_panels.js). Without the frame (a test's bare host) the same parts stand in a bar of the page's own.
  build(){
    const h=this.h.bind(this),frame=this.host.studioFrame??null;
    this.root=h('div',{class:'vs-root ot-root',role:'region','aria-label':'운용 트위닝'});
    this.views=h('div',{class:'adt-seg ot-views',role:'group','aria-label':'화면'},...VIEWS.map(([id,text])=>
      h('button',{type:'button',text,dataset:{view:id},'aria-pressed':String(id===this.view),onclick:()=>this.show(id)})));
    // Where the link stands. Pressed, it opens the source's settings.
    this.linkChip=h('button',{type:'button',class:'adt-chip ot-link',dataset:{tone:'idle'},title:'연결 설정',
      onclick:()=>{this.show('link');this.select('source',{open:true});}},
      this.live.linkLabel=h('span',{class:'ot-link__label'}),this.live.linkAddress=h('span',{class:'ot-link__address'}));
    const end=h('div',{class:'ot-bar__end'});
    this.linkView=this.buildLink();this.twinningView=this.buildTwinning();
    this.root.append(...(frame?[]:[h('header',{class:'ot-bar'},this.views,h('span',{class:'ot-bar__spacer'}),end)]),
      h('div',{class:'ot-body'},this.linkView,this.twinningView));
    this.host.append(this.root);
    if(frame){frame.scene();frame.views.append(this.views);}
    const tools=frame?frame.tools:end;
    const P=this.panels=new ScenePanels({document:this.document,host:this.linkView,toggles:tools,page:'operational_twin'});
    P.group.className+=' ot-panel-toggles';
    this.detailPanel=P.add({id:'detail',title:'상세',icon:'info',dock:'right',open:true,body:this.inspector});
    this.detailTitle=this.detailPanel.head.querySelector('.adt-float__title');
    // On a phone held upright the picture scrolls in what the sheet leaves above it (--ot-sheet).
    this.sheetWatch=watchSheet(this.window,P,this.linkView,'--ot-sheet');
    this.divider=h('span',{class:'adt-bar-divider','aria-hidden':'true'});
    tools.append(this.divider,this.linkChip);
    this.frameNodes=frame?[this.views,this.divider,this.linkChip]:[];
    this.show(this.view);
  }
  nodeButton(id,icon){
    const sub=this.live[`${id}Sub`]=this.h('span',{class:'ot-node__sub'});
    return this.h('button',{type:'button',class:'ot-node',dataset:{node:id},'aria-pressed':'false',onclick:()=>this.select(id,{open:true})},
      this.icon(icon,20),this.h('span',{class:'ot-node__text'},this.h('strong',{text:BLOCKS[id]}),sub),this.h('i',{class:'ot-dot','aria-hidden':'true'}));
  }
  // 연결: the architecture as a picture on the page's ground, centred in what the detail panel leaves free.
  buildLink(){
    const h=this.h.bind(this);
    const flows=h('div',{class:'ot-flows',role:'group','aria-label':'보내는 것'},...FLOWS.map(flow=>h('button',{type:'button',class:'ot-flow',dataset:{node:flow.id},
      'aria-pressed':'false',onclick:()=>this.select(flow.id,{open:true})},h('span',{class:'ot-flow__title',text:flow.title}),h('span',{class:'ot-flow__line','aria-hidden':'true'}),
      this.live[`${flow.id}Sub`]=h('span',{class:'ot-flow__sub'}))));
    const arrow=()=>h('i',{class:'ot-arrow','aria-hidden':'true'});
    this.board=h('div',{class:'ot-board',role:'group','aria-label':'연결 구성'},
      h('section',{class:'ot-domain',dataset:{domain:'physical'}},h('h3',{text:DOMAINS.physical}),this.nodeButton('source','radar')),
      flows,
      h('section',{class:'ot-domain',dataset:{domain:'twin'}},h('h3',{text:DOMAINS.twin}),
        h('div',{class:'ot-chain'},this.nodeButton('p2d','link'),arrow(),this.nodeButton('twinning','compare'),arrow(),this.nodeButton('state','plane'))));
    // The chosen block's detail: the body of the panel that floats at the right (its name is the panel's title).
    this.inspector=h('div',{class:'ot-inspector'});
    return h('div',{class:'ot-view',dataset:{view:'link'}},h('div',{class:'ot-area'},this.board));
  }
  // 트위닝: the module's steps and what the Twin holds, beside the aircraft it reports, laid out on the ground.
  buildTwinning(){
    const h=this.h.bind(this);
    this.stageList=h('ol',{class:'ot-stages'});this.stateTiles=h('div',{class:'ot-tiles'});
    this.fleetCount=h('span',{class:'ot-count'});this.fleetBody=h('tbody');this.detailBox=h('div',{class:'ot-detail',hidden:true});
    const table=h('table',{class:'ot-table'},h('thead',{},h('tr',{},...['기체','구간','단계','관측','추정','수평 σ'].map(text=>h('th',{scope:'col',text})))),this.fleetBody);
    this.twinningBody=h('div',{class:'ot-twinning'},
      h('section',{class:'ot-pipeline'},h('h3',{text:BLOCKS.twinning}),this.stageList,h('h3',{text:BLOCKS.state}),this.stateTiles),
      h('section',{class:'ot-fleet'},h('h3',{},'기체 상태',this.fleetCount),h('div',{class:'ot-table-wrap'},table),this.detailBox));
    this.twinningEmpty=h('div',{class:'ot-empty'},this.icon('link',32),this.live.emptyText=h('p'),
      this.button('연결 설정',{primary:true,small:false,onclick:()=>{this.show('link');this.select('source',{open:true});}}));
    return h('div',{class:'ot-view',dataset:{view:'twinning'}},this.twinningBody,this.twinningEmpty);
  }
  show(view){
    this.view=view;
    if(!this.root)return;
    this.root.dataset.view=view;
    this.linkView.hidden=view!=='link';this.twinningView.hidden=view!=='twinning';
    for(const button of this.views.children)button.setAttribute('aria-pressed',String(button.dataset.view===view));
    // The detail belongs to the picture: its button stands in the bar only beside it.
    if(this.panels)this.panels.group.hidden=view!=='link';
    if(this.divider)this.divider.hidden=view!=='link';
    if(view==='link')this.select(this.node);else this.paint();
  }
  // open: the block was pressed on the picture, so a detail panel that was put away comes back for it.
  select(node,{open=false}={}){
    this.node=node;
    for(const button of this.board.querySelectorAll('[data-node]'))button.setAttribute('aria-pressed',String(button.dataset.node===node));
    this.inspector.replaceChildren(...this.panel(node));
    if(this.detailPanel){
      const title=blockTitle(node),flow=FLOWS.find(item=>item.id===node);
      this.text(this.detailTitle,title);this.detailPanel.panel.setAttribute('aria-label',title);
      this.panels.setMeta('detail',flow?(flow.required?'필수':'선택'):'');
      if(open)this.panels.set('detail',true);
    }
    this.paint();
  }

  // ---- what is said about each block: the detail panel's body. Its name is the panel's title, never repeated here.
  panel(node){
    const h=this.h.bind(this),flow=FLOWS.find(item=>item.id===node);
    if(flow)return [h('code',{class:'ot-request',text:flow.request}),
      h('div',{class:'ot-chips'},h('span',{class:'ot-tag',text:flow.every}),h('span',{class:'ot-tag',text:'JSON'})),
      h('ul',{class:'ot-carries'},...flow.carries.map(text=>h('li',{text}))),
      this.live.flowLive=h('p',{class:'ot-figure'}),
      ...this.kit()];
    if(node==='source'){
      const known=sourceParts(this.report?.source_url),enter=event=>{if(event.key==='Enter')void this.connect();};
      const where='이 PC, 내부망 또는 VPN의 IPv4 주소';
      // Built before the first reading, the fields take the source's address once, when it is known.
      this.prefill=!known;
      this.hostInput=h('input',{type:'text',class:'adt-input adt-input--s ot-host',inputMode:'decimal',autocomplete:'off',placeholder:'192.168.0.12',
        value:known?.host??'','aria-label':'송신 서버 IP 주소',title:where,onkeydown:enter});
      this.hostInput.setAttribute('spellcheck','false');
      this.portInput=h('input',{type:'number',class:'adt-input adt-input--s ot-port',min:1024,max:65535,value:String(known?.port??DEFAULT_PORT),'aria-label':'포트',onkeydown:enter});
      this.connectButton=this.button('연결',{primary:true,title:'연결하면 0.1초마다 조회',onclick:()=>void this.connect()});
      this.disconnectButton=this.button('연결 해제',{onclick:()=>void this.disconnect()});
      this.enableButton=this.button('수신 켜기',{onclick:()=>void this.enable()});
      return [h('div',{class:'ot-form'},
          h('label',{class:'adt-field',title:where},h('span',{text:'IP 주소'}),this.hostInput),
          h('label',{class:'adt-field'},h('span',{text:'포트'}),this.portInput)),
        h('div',{class:'ot-actions'},this.connectButton,this.disconnectButton,this.enableButton),
        this.live.sourceState=h('p',{class:'ot-state',role:'status'}),this.live.sourceNotice=h('p',{class:'ot-notice',role:'alert'}),
        ...this.kit()];
    }
    if(node==='p2d')return [this.live.p2dTiles=h('div',{class:'ot-tiles ot-tiles--3'}),this.live.p2dClock=h('p',{class:'ot-figure'})];
    if(node==='twinning')return [this.live.twinningList=h('ul',{class:'ot-mini-stages'}),
      h('div',{class:'ot-actions'},this.button('트위닝 보기',{primary:true,onclick:()=>this.show('twinning')}))];
    return [this.live.stateTiles=h('div',{class:'ot-tiles'})];
  }
  // 송신 측 자료: what the sender's side needs, a row a file, the kind of file as a tag.
  kit(){
    const h=this.h.bind(this);
    return [h('h3',{class:'adt-section-title ot-kit__title',text:'송신 측 자료'}),
      h('div',{class:'ot-kit'},...SENDER_KIT.map(item=>h('a',{class:'ot-kit__row',href:KIT+item.file,download:item.file,title:`${item.file} 내려받기`},
        this.icon('download',16),h('span',{class:'ot-kit__label',text:item.label}),h('span',{class:'ot-tag',text:item.file.split('.').pop().toUpperCase()}))))];
  }
  tiles(box,items){
    box.replaceChildren(...items.map(([label,value,state])=>this.h('div',{class:'ot-tile',dataset:state?{state}:{}},this.h('span',{text:label}),this.h('strong',{text:String(value)}))));
  }
  text(node,value){if(node&&node.textContent!==value)node.textContent=value;}
  // A tooltip, written only when it changes.
  tip(node,value){if(node&&(node.getAttribute('title')??'')!==value)node.setAttribute('title',value);}

  // ---- what the last reading says
  paint(){
    if(!this.root)return;
    const report=this.report,state=this.failed?{level:'error',label:'서버 응답 없음'}:linkState(report),parts=sourceParts(report?.source_url);
    const address=parts?`${parts.host}:${parts.port}`:'';
    this.root.dataset.link=state.level;
    this.text(this.live.linkLabel,state.label);this.text(this.live.linkAddress,address);
    const tone=LINK_TONES[state.level]??'idle';
    if(this.linkChip.dataset.tone!==tone)this.linkChip.dataset.tone=tone;
    // The chip says the word; why, in the server's own words, is its tooltip. Spoken, the word and the address stay apart.
    const why=this.failed?'서버 응답 없음':state.detail??report?.message??'';
    this.tip(this.linkChip,why?`${why}, 연결 설정`:'연결 설정');
    const spoken=`${state.label}${address?` ${address}`:''}, 연결 설정`;
    if(this.linkChip.getAttribute('aria-label')!==spoken)this.linkChip.setAttribute('aria-label',spoken);
    if(this.view==='link')this.paintLink(report,state,address);else this.paintTwinning(report,state);
  }
  paintLink(report,state,address){
    const counters=report?.counters??{},stages=twinningStages(report,this.rate),tiles=currentState(report),operations=report?.operations;
    const reporting=operationsReported(report);
    this.text(this.live.sourceSub,address||'주소 없음');
    this.text(this.live.sensorSub,state.level==='receiving'&&this.rate!==null?`${this.rate.toFixed(1)} 패킷/초`:'필수');
    this.text(this.live.reportsSub,reporting?`사건 ${(operations.event_count??0).toLocaleString('ko-KR')}건`:'선택');
    this.text(this.live.plansSub,reporting?(operations.history_complete?'동기화됨':'받는 중'):'선택');
    this.text(this.live.p2dSub,stages[0].value);
    this.text(this.live.twinningSub,`추정 ${stages[4].value}`);
    this.text(this.live.stateSub,`기체 ${tiles[0].value}대`);
    const flowing=state.level==='receiving'||state.level==='stale';
    for(const flow of this.linkView.querySelectorAll('.ot-flow'))
      flow.dataset.state=!flowing?'idle':flow.dataset.node==='sensor'||reporting?'flowing':'idle';
    // The panel beside the picture.
    if(this.node==='source'){
      const linked=Boolean(report?.source_url),known=sourceParts(report?.source_url);
      if(this.prefill&&known&&!this.hostInput.value&&this.document.activeElement!==this.hostInput){
        this.prefill=false;this.hostInput.value=known.host;this.portInput.value=String(known.port);
      }
      this.connectButton.disabled=this.pending;this.disconnectButton.disabled=this.pending||!linked;
      this.disconnectButton.hidden=!linked;this.enableButton.hidden=!linked||report?.enabled!==false;this.enableButton.disabled=this.pending;
      // One short line; the server's own words (an exception's name among them) are its tooltip.
      const line=this.failed?{text:state.label,detail:''}:linkLine(report,state);
      this.live.sourceState.dataset.level=state.level;
      this.text(this.live.sourceState,line.text);this.tip(this.live.sourceState,line.detail);
      this.text(this.live.sourceNotice,this.notice);
    }else if(this.node==='p2d'){
      // Counts are written as everywhere else on the page (1,200), an unknown one as a dash.
      const count=value=>Number.isFinite(value)?value.toLocaleString('ko-KR'):'—';
      this.tiles(this.live.p2dTiles,[['수락',count(counters.accepted)],['누락',count(counters.missing_packets),counters.missing_packets?'caution':''],
        ['중복',count(counters.duplicates)],['거부',count(counters.rejected),counters.rejected?'caution':''],['건너뜀',count(counters.coalesced_packets)],['병렬 조회',count(report?.telemetry_shards)]]);
      // The clock difference once it is measured, with how sure it is; until then the one word.
      const clock=stages[3],measured=Number.isFinite(report?.clock?.sampled_at);
      this.text(this.live.p2dClock,measured?`${clock.title} ${clock.value}, ${clock.note}`:`${clock.title} ${clock.value}`);
    }else if(this.node==='twinning'){
      this.live.twinningList.replaceChildren(...stages.map(stage=>this.h('li',{dataset:{level:stage.level}},this.h('i',{class:'ot-dot','aria-hidden':'true'}),
        this.h('span',{text:stage.title}),this.h('strong',{text:stage.value}))));
    }else if(this.node==='state'){
      this.tiles(this.live.stateTiles,tiles.map(tile=>[tile.title,`${tile.value}${tile.unit}`]));
    }else{
      const flow=FLOWS.find(item=>item.id===this.node);
      this.text(this.live.flowLive,flow.id==='sensor'?(flowing?`수락 ${(counters.accepted??0).toLocaleString('ko-KR')}, 누락 ${(counters.missing_packets??0).toLocaleString('ko-KR')}`:'수신 대기')
        :reporting?`사건 ${(operations.event_count??0).toLocaleString('ko-KR')}건, ${operations.history_complete?'동기화됨':'받는 중'}`:'수신 없음');
    }
  }
  paintTwinning(report,state){
    const linked=Boolean(report?.source_url);
    this.twinningBody.hidden=!linked;this.twinningEmpty.hidden=linked;
    if(!linked){this.text(this.live.emptyText,this.failed?'서버 응답 없음':'연결된 운용 시스템 없음');return;}
    this.stageList.replaceChildren(...twinningStages(report,this.rate).map((stage,index)=>this.h('li',{class:'ot-stage',dataset:{level:stage.level}},
      this.h('b',{text:String(index+1).padStart(2,'0')}),this.h('span',{class:'ot-stage__title',text:stage.title}),
      this.h('strong',{text:stage.value}),this.h('small',{text:stage.note}))));
    this.tiles(this.stateTiles,currentState(report).map(tile=>[tile.title,`${tile.value}${tile.unit}`]));
    const rows=aircraftRows(report);
    this.text(this.fleetCount,`${rows.length}대`);
    const key=JSON.stringify(rows)+this.picked;
    if(key!==this.rowsKey){
      this.rowsKey=key;
      this.fleetBody.replaceChildren(...(rows.length?rows.map(row=>this.h('tr',{tabIndex:0,dataset:{fresh:String(row.fresh)},'aria-selected':String(row.id===this.picked),
        onclick:()=>this.pick(row.id),onkeydown:event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();this.pick(row.id);}}},
        this.h('th',{scope:'row',text:row.name}),...[row.route,missionStage(row.phase),row.age,row.mode,row.sigma].map(text=>this.h('td',{text}))))
        :[this.h('tr',{class:'ot-table__empty'},this.h('td',{colSpan:6,text:state.level==='receiving'?'보고된 기체 없음':'관측 대기'}))]));
    }
    if(this.picked&&!rows.some(row=>row.id===this.picked)){this.picked=null;this.detail=null;}
    this.paintDetail();
  }
  pick(id){
    this.picked=this.picked===id?null:id;this.detail=null;this.rowsKey=null;
    this.paint();
    if(this.picked)void this.readDetail(this.generation);
  }
  paintDetail(){
    if(!this.detailBox)return;
    const detail=this.picked&&this.detail?.entity_id===this.picked?this.detail:null;
    this.detailBox.hidden=!this.picked;
    if(!this.picked)return;
    if(!detail){this.detailBox.replaceChildren(this.h('p',{class:'ot-hint',text:'관측 내역 받는 중'}));return;}
    const lag=detail.latency_breakdown??{},offset=detail.clock_offset_s??0;
    const sensors=Object.entries(detail.sensors??{}).map(([name,sensor])=>[sensorName(name),`${sensor.nominal_hz} Hz, ${seconds(detail.server_time-sensor.sample_time-offset)}`]);
    const box=this.h('div',{class:'ot-tiles ot-tiles--3'}),sensorBox=this.h('div',{class:'ot-tiles ot-tiles--3'});
    this.tiles(box,[['관측 → 송신',seconds(lag.sender_age_s)],['전송',seconds(lag.transport_s)],['수신 후',seconds(lag.receiver_age_s)]]);
    this.tiles(sensorBox,sensors);
    this.detailBox.replaceChildren(this.h('h4',{text:`${detail.entity_id.replace(/^physical:/,'')} ${detail.mission_id}`}),box,sensorBox,
      this.h('p',{class:'ot-hint',text:detail.estimator??''}));
  }

  // ---- what the operator asks for
  async act(run){
    if(this.pending)return;
    this.pending=true;this.notice='';this.paint();
    try{
      const report=await run();
      if(report&&'source_url' in report){this.rate=null;this.report=report;this.reportAt=this.now();}
    }catch(error){this.notice=error.message;this.followLink=false;}
    this.pending=false;this.paint();
    if(this.active)this.schedule(250);
  }
  connect(){
    const wanted=sourceUrl(this.hostInput.value,this.portInput.value);
    if(wanted.error){this.notice=wanted.error;this.paint();return Promise.resolve();}
    return this.act(async()=>{
      const report=await this.call('/api/live/uam/source',{method:'PUT',body:{source_url:wanted.url}});
      // Asking for a link is asking to receive: reception that was switched off is switched on with it.
      if(report?.enabled===false)await this.call('/api/library/sources',{method:'PUT',body:{sources:{uam:{enabled:true}}}});
      this.followLink=true;
      return report;
    });
  }
  disconnect(){return this.act(()=>this.call('/api/live/uam/source',{method:'DELETE'}));}
  enable(){return this.act(async()=>{await this.call('/api/library/sources',{method:'PUT',body:{sources:{uam:{enabled:true}}}});return null;});}
}
