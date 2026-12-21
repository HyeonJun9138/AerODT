// VehicleTwin's synchronisation settings (동기화 설정): one vehicle is linked here, and
// looked at part by part to see that it moves as it reports.
//
// The receiver, its polling and its 60 second record are TwinningTestPanel's, unchanged.
// This file gives them a frame drawn with the design system and the life of a studio page.
// The airframe alone on an empty ground fills the page (DESIGN.md "바깥과 안"), turned and
// articulated to what it reports, with each part's reading set beside it and joined to the
// part by a line. What is asked of the receiver stands in the studio's bar: the airframe
// beside the title; the panels' buttons, 시험 모드, where the receiver stands and the one
// action at its end. The link, the instruments, the streams heard and the last minute float
// over the ground as panels (shell/scene_panels.js); only the link is open at first.
// The map is the monitoring page's (vehicle_monitor_studio.js), which watches the same
// receiver; so leaving this page does not stop it. It is stopped by its own button, and
// when the browser page itself goes away.
//
// Some of what the receiver writes is said again here in the page's own words: its status
// line becomes the status chip, its English instrument lines become value lists. The
// receiver's own copies are kept in a hidden holder, so it writes them as it always has.
import {TwinningTestPanel} from './twinning_test_panel.js';
import {GROUP_TITLES,SURFACE_NODES,chartExtent,facingOf,layoutOf,partReading,partsOf,receiverStatus,streamRows,systemFacts} from './link_test_parts.js';
import {ScenePanels} from '../../../../../platform/web/shell/scene_panels.js';
import {showCredits,hideCredits} from '../../../../../platform/web/shell/scene_credits.js';
import {iconSvg} from '../../../../../platform/web/shell/icons.js';

const STYLE=new URL('./link_test_studio.css',import.meta.url).href;
// The page's name for what it remembers (open panels) and for what it credits.
const PAGE='link_test';
const PORTS={jsonl_tcp:5005,mavlink_udp:14550};
const TRANSPORT_NOTES={
  jsonl_tcp:'보내는 기기 → 이 PC의 TCP 포트, 한 줄에 JSON 하나',
  mavlink_udp:'기체 → 이 PC의 UDP 포트, 받기만 하고 기체로 송신 없음',
};
// What the instruments panel shows in full is not repeated under the aircraft while that panel is open.
const ON_INSPECTOR=new Set(['imu','gps']);
// The side columns need this much of the ground the panels leave free; a narrower one shows the airframe alone.
const ELBOW=18,NARROW=540;

// On a phone held upright the panels are one sheet along the foot of the page (shell/scene_panels.js sheet()): the
// ground is marked while they are (data-sheet), with how much of it the sheet covers, from its foot up to the sheet's
// top, in a property of its own.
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

// The page's own stylesheet, asked for once and waited for so the frame is not seen bare.
function loadStyle(document){
  const head=document.head;
  const present=head.querySelector('link[data-link-test-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-link-test-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}

// Every part of the page, named for the receiver (data-tt) and for the page (data-lts). On attach each is set
// where it stands: the ground and its own tools in the page; the airframe choice, 시험 모드, the status and the
// action in the studio's bar; the panels' contents in their panels; the credits in the 출처.
const FRAME=`
<div class="lts-body" data-lts="body">
  <section class="lts-stage" aria-label="비행체와 파츠별 수신값">
    <div class="lts-view" data-lts="view">
      <div class="lts-preview" data-tt="preview"></div>
      <div class="lts-callouts" data-lts="callouts"><svg class="lts-leaders" data-lts="leaders" aria-hidden="true"></svg></div>
    </div>
  </section>
  <div class="lts-tools">
    <button type="button" class="adt-btn adt-btn--s adt-icon-btn" data-tt="camera" aria-label="처음 시점으로" title="처음 시점으로">${iconSvg('locate',{size:16})}</button>
    <div class="lts-devices" data-tt="devices" role="group" aria-label="보내는 기기"></div>
    <span class="lts-tools__state" data-tt="model-status" role="status">준비 중</span>
  </div>
  <p class="lts-error" data-tt="error" role="alert"></p>
  <div hidden><span data-tt="gps-map-status"></span><select data-tt="view"><option value="locked"></option></select>
    <div data-tt="attitude-values"></div><div data-tt="applied"></div><span data-tt="horizon-wait"></span><div data-tt="acceleration-values"></div><span data-tt="acceleration-frame"></span><div data-tt="metrics"></div></div>
</div>
<div class="lts-bar__views" data-lts="bar-views">
  <select class="adt-select adt-select--s lts-asset" data-tt="asset" aria-label="시험 비행체" title="시험 비행체"></select>
</div>
<div class="lts-bar__end" data-lts="bar-tools">
  <span class="adt-chip lts-status" data-tt="status" data-tone="idle" role="status">확인 중</span>
  <label class="adt-check lts-mode" title="켜면 수신 시작 가능, 끄면 수신 중지"><input data-tt="mode" type="checkbox"><span>시험 모드</span></label>
  <button type="button" class="adt-btn adt-btn--primary adt-btn--s" data-tt="start">수신 시작</button>
  <button type="button" class="adt-btn adt-btn--s" data-tt="stop" hidden>중지</button>
</div>
<div class="lts-link" data-lts="link">
  <div class="lts-fields">
    <label class="lts-field"><span>수신 방식</span><select class="adt-select adt-select--s" data-tt="transport" aria-label="수신 방식"><option value="jsonl_tcp">JSON (TCP)</option><option value="mavlink_udp">MAVLink (UDP)</option></select></label>
    <label class="lts-field"><span>수신 IP</span><input class="adt-input adt-input--s" data-tt="host" value="0.0.0.0" aria-label="수신 IP" title="0.0.0.0: 이 PC의 모든 IPv4 주소. 암호화와 인증 없음, 믿을 수 있는 내부망 전용"></label>
    <label class="lts-field"><span>포트</span><input class="adt-input adt-input--s" data-tt="port" type="number" min="1024" max="65535" value="5005" aria-label="포트"></label>
  </div>
  <div class="lts-fields">
    <label class="lts-field"><span>모델 기수 정렬</span><select class="adt-select adt-select--s" data-tt="mount" aria-label="모델 기수 정렬"><option value="0">기본</option><option value="90">+90°</option><option value="180">180°</option><option value="270">−90°</option></select></label>
  </div>
  <button type="button" class="adt-btn adt-btn--s" data-tt="calibrate" title="지금 받은 자세를 모델의 수평 기준으로">현재 자세를 기준으로</button>
  <section class="lts-path" aria-label="수신 경로">
    <h3 title="보내는 쪽의 내부 상태는 보이지 않음, 실제 운항 상태는 바뀌지 않음">수신 경로</h3>
    <div class="lts-flow__nodes" data-tt="flow-nodes" data-pulse="none"><span data-tt="flow-tcp">TCP 대기</span><b aria-hidden="true">→</b><span data-tt="flow-parse">정상해석 대기</span><b aria-hidden="true">→</b><span data-tt="flow-twin">트윈 표시 대기</span></div>
    <span class="lts-flow__state" data-tt="flow-state"></span>
    <details class="lts-raw" data-lts="channels" hidden><summary class="adt-btn adt-btn--quiet adt-btn--s">출력 채널${iconSvg('down',{size:16})}</summary><dl class="lts-channels">
      <dt>출력 1–4</dt><dd>로터 전방 좌우, 후방 좌우</dd>
      <dt>출력 5–6</dt><dd>전방 틸트 좌우 (1000 µs 위, 2000 µs 앞)</dd>
      <dt>출력 7–10</dt><dd>에일러론 좌우, 러더베이터 좌우 (1500 ± 500 µs = ± 20°)</dd>
      <dt>ESC_STATUS</dt><dd>로터 회전수 rpm[0–3]</dd>
    </dl></details>
    <details class="lts-raw"><summary class="adt-btn adt-btn--quiet adt-btn--s">패킷과 연결 기록${iconSvg('down',{size:16})}</summary><div class="lts-raw__body"><pre data-tt="raw">—</pre><pre data-tt="events"></pre></div></details>
  </section>
</div>
<div class="lts-instruments" data-lts="instruments">
  <p class="adt-empty lts-empty" data-lts="instruments-empty">수신 없음</p>
  <section class="lts-card" data-lts="attitude-card" hidden>
    <h3>자세 <span data-tt="attitude-status"></span></h3>
    <div class="lts-attitude">
      <div class="lts-horizon" data-lts="horizon-box" data-live="false"><div class="lts-horizon__plane" data-tt="horizon"><div class="lts-horizon__sky"></div><div class="lts-horizon__ground"></div></div>
        <svg class="lts-horizon__reference" viewBox="0 0 64 64" aria-hidden="true"><path d="M12 32h15l5 5 5-5h15"/><circle cx="32" cy="32" r="1.6"/></svg></div>
      <dl class="adt-kv lts-kv" data-lts="attitude"></dl>
    </div>
  </section>
  <section class="lts-card" data-lts="acceleration-card" hidden>
    <h3>가속도 <span data-tt="acceleration-status"></span></h3>
    <dl class="lts-triple" data-lts="acceleration"></dl>
    <small class="lts-card__note" data-lts="acceleration-note">FRD, m/s²</small>
  </section>
  <section class="lts-card" data-lts="gps-card" hidden>
    <h3>GPS <span data-tt="gps-status"></span></h3>
    <dl class="adt-kv lts-kv" data-tt="gps-values"></dl>
  </section>
</div>
<div class="lts-received" data-lts="received">
  <div class="lts-streams" data-lts="streams"></div>
  <section class="lts-card">
    <h3>수신 통계</h3>
    <dl class="adt-kv lts-kv" data-lts="metrics"></dl>
  </section>
  <section class="lts-card" data-lts="system-card" hidden>
    <h3>기체 상태</h3>
    <dl class="adt-kv lts-kv" data-lts="system"></dl>
  </section>
</div>
<div class="lts-history" data-lts="history">
  <p class="adt-empty lts-empty" data-lts="history-empty">기록 없음</p>
  <div class="lts-chart"><h3>자세 추이 <small><b class="lts-series-0">롤</b> <b class="lts-series-1">피치</b> <b class="lts-series-2">요</b> <span data-lts="attitude-scale"></span></small></h3><div class="lts-chart__plot" data-tt="attitude-chart"></div></div>
  <div class="lts-chart"><h3>가속도 추이 <small><b class="lts-series-0">X</b> <b class="lts-series-1">Y</b> <b class="lts-series-2">Z</b> <span data-lts="acceleration-scale"></span></small></h3><div class="lts-chart__plot" data-tt="acceleration-chart"></div></div>
  <span class="lts-history-status" data-tt="history-status"></span>
</div>
<div data-lts="credits"><span data-tt="credit"></span><div data-tt="engine-credit"></div></div>`;
// The names the receiver looks its parts up by, all of them in FRAME.
const NAMES=[...FRAME.matchAll(/data-tt="([a-z-]+)"/g)].map(match=>match[1]);

export class LinkTestStudio extends TwinningTestPanel{
  constructor({document=globalThis.document,window=document?.defaultView,host,style=loadStyle,
    loadAircraft=()=>import('/visualization/twinning_aircraft_view.js'),...receiver}={}){
    super({document,...receiver});
    Object.assign(this,{window,host,style,loadAircraft});
    this.parts=[];this.partsKey=null;this.labels=new Map();this.facing='behind';this.edges=null;this.started=null;this.inspecting=false;
    this.places=null;this.panels=null;this.barNodes=[];this.creditBox=null;
    // The receiver asks for "the preview"; on this page that is the airframe on an empty ground.
    this.loadPreview=()=>this.loadAircraft().then(module=>({TwinningPreview:module.TwinningAircraftView}));
  }
  frame(){
    const root=this.el('div');root.className='lts-root';
    root.setAttribute('role','region');root.setAttribute('aria-label','동기화 설정');root.tabIndex=-1;
    root.innerHTML=FRAME;
    return root;
  }
  part(key){return this.dialog?.querySelector(`[data-lts=${key}]`);}
  // The ground fills the page (DESIGN.md "바깥과 안"). The airframe choice stands beside the studio's title; the
  // panels' buttons, 시험 모드, where the receiver stands and the one action at the bar's end. Without the studio
  // (a test's bare host) the same parts stand in a bar of the page's own.
  attach(root){
    const own=key=>root.querySelector(`[data-lts=${key}]`),frame=this.host.studioFrame??null;
    // Every part the receiver names, wherever it is about to stand (TwinningTestPanel.place).
    this.places=new Map(NAMES.map(key=>[key,root.querySelector(`[data-tt=${key}]`)]));
    const body=own('body'),views=own('bar-views'),tools=own('bar-tools');
    // Cesium writes the airframe view's credits here; the box itself is shown in the studio's 출처 (present()).
    this.creditBox=own('credits');
    for(const node of [views,tools,this.creditBox])node.remove();
    this.host.append(root);
    let toggles;
    if(frame){frame.scene();frame.views.append(views);toggles=frame.tools;}
    else{
      const bar=this.el('header'),spacer=this.el('span');bar.className='lts-bar';spacer.className='lts-bar__spacer';
      bar.append(views,spacer);body.before(bar);toggles=bar;
    }
    // The link is what is needed first; the instruments, the streams heard and the last minute a button away.
    const P=this.panels=new ScenePanels({document:this.document,host:body,toggles,page:PAGE,sceneTools:true});
    P.add({id:'link',title:'연결',icon:'link',dock:'right',open:true,body:own('link')});
    P.add({id:'instruments',title:'계기',icon:'gauge',dock:'right',open:false,body:own('instruments')});
    P.add({id:'received',title:'수신 항목',icon:'list',dock:'left',open:false,body:own('received')});
    P.add({id:'history',title:'최근 60초',icon:'chart',dock:'left',open:false,body:own('history')});
    // On a phone held upright the airframe keeps to what the sheet leaves above it (--lts-sheet).
    this.sheetWatch=watchSheet(this.window,P,body,'--lts-sheet');
    const divider=this.el('span');divider.className='adt-bar-divider';divider.setAttribute('aria-hidden','true');
    toggles.append(divider,tools);
    this.barNodes=frame?[views,divider,tools]:[];
    const tt=key=>this.places.get(key);
    tt('transport').addEventListener('change',()=>{tt('port').value=String(PORTS[tt('transport').value]);this.paintTransport();this.syncParts();});
    tt('asset').addEventListener('change',()=>this.syncParts());
  }
  present(){
    // The credits go to the studio's 출처 (shell/scene_credits.js), not onto the ground. The empty ground draws
    // nothing of Cesium ion's; the model's own credit is in the box with the engine's.
    showCredits(this.document,PAGE,{nodes:[this.creditBox]});
    this.paintTransport();this.syncParts();
  }
  detach(root){
    hideCredits(this.document,PAGE);
    this.sheetWatch?.disconnect();this.sheetWatch=null;
    this.panels?.destroy();this.panels=null;
    for(const node of this.barNodes)node.remove();this.barNodes=[];
    root.remove();this.places=null;this.creditBox=null;
    this.labels=new Map();this.parts=[];this.partsKey=null;this.edges=null;this.facing='behind';this.streamsKey=null;this.inspecting=false;
  }
  // The receiver's parts stand in the page, the studio's bar and the 출처: each is looked up where it was put.
  place(d,key){return this.places?.get(key)??super.place(d,key);}

  // ---- what the receiver lets a frame decide
  preferredAsset(){return 'kp2a';}
  previewOptions(){
    return {background:this.ground(),onFrame:()=>this.placeParts(),surfaceNodes:SURFACE_NODES[this.$('asset').value]??{}};
  }
  previewStatus(status){
    // Once it is drawn there is nothing to say; the corner is left to the readings.
    return ({ready:'',loading:'기체 불러오는 중',error:'기체 표시 실패',unavailable:'모델 없음'})[status]??status;
  }
  // The empty ground follows the theme: white on the light one, near black on the dark.
  ground(){return this.window?.getComputedStyle?.(this.dialog).getPropertyValue('--lts-ground').trim()||'#ffffff';}
  transport(){return this.state?.enabled&&this.state.transport?this.state.transport:this.$('transport').value;}

  // What the chosen transport means is said where it is chosen, on hover.
  paintTransport(){
    const transport=this.$('transport').value;
    this.$('transport').title=TRANSPORT_NOTES[transport];
    this.part('channels').hidden=transport!=='mavlink_udp';
  }

  // ---- the readings beside the parts
  // Built once for a model, a transport and whether the instruments panel is open: a column
  // for each side of the airframe, its parts grouped under headings, and a row under the
  // aircraft for what belongs to the whole and is not in the open instruments panel.
  syncParts(){
    if(!this.dialog)return;
    this.parts=partsOf(this.$('asset').value,this.transport());
    this.inspecting=this.panels?.isOpen('instruments')??false;
    const key=`${this.parts.map(part=>part.id).join()}|${this.inspecting}`;
    if(key!==this.partsKey){
      this.partsKey=key;this.labels=new Map();this.edges=null;
      const shown=this.parts.filter(part=>part.side||!(this.inspecting&&ON_INSPECTOR.has(part.body)));
      const layer=this.part('callouts'),svg=this.part('leaders'),layout=layoutOf(shown);
      for(const node of Array.from(layer.children))if(node!==svg)node.remove();
      svg.replaceChildren();
      const heading=title=>{const node=this.el('h4',title);node.className='lts-group__title';return node;};
      for(const side of ['left','right']){
        if(!layout[side].length)continue;
        const column=this.el('div');column.className='lts-column';column.dataset.body=side;
        for(const group of layout[side]){
          const section=this.el('section');section.className='lts-group';
          section.append(heading(group.title),...group.parts.map(part=>this.label(part,svg)));
          column.append(section);
        }
        layer.append(column);
      }
      if(layout.whole.length){
        const row=this.el('div');row.className='lts-whole__row';row.append(...layout.whole.map(part=>this.label(part,null)));
        const whole=this.el('section');whole.className='lts-whole';whole.append(heading(GROUP_TITLES.airframe),row);
        layer.append(whole);
      }
      layer.dataset.columns=String(Boolean(layout.left.length||layout.right.length));
      this.faceColumns(this.facing);
    }
    this.paintParts();
  }
  // One reading: its name, the figure with its unit, and a quieter line. A part that has a
  // place on the airframe also gets a line to it.
  label(part,svg){
    const node=this.el('div');node.className='lts-callout';
    const value=this.el('strong'),figure=this.el('b','—'),unit=this.el('i',''),note=this.el('small','');
    value.append(figure,unit);node.append(this.el('span',part.label),value,note);
    const held={node,figure,unit,note,line:null,dot:null,drawn:''};
    if(svg){
      const ns='http://www.w3.org/2000/svg';
      held.line=this.document.createElementNS(ns,'path');held.dot=this.document.createElementNS(ns,'circle');
      held.dot.setAttribute('r','0');svg.append(held.line,held.dot);
    }
    this.labels.set(part.id,held);
    return node;
  }
  paintParts(){
    for(const part of this.parts){
      const label=this.labels.get(part.id);if(!label)continue;
      const reading=partReading(part,this.state);
      if(label.figure.textContent!==reading.figure)label.figure.textContent=reading.figure;
      if(label.unit.textContent!==reading.unit)label.unit.textContent=reading.unit;
      if(label.note.textContent!==reading.note){label.note.textContent=reading.note;label.node.title=reading.note;}
      for(const element of [label.node,label.line,label.dot])if(element)element.dataset.state=reading.state;
    }
  }
  // Seen from behind, the left of the airframe is on the left of the stage; from ahead the columns change sides.
  faceColumns(facing){
    this.facing=facing;this.edges=null;
    for(const column of this.part('callouts').querySelectorAll('.lts-column'))
      column.dataset.screen=(column.dataset.body==='left')===(facing==='behind')?'left':'right';
  }
  // Where each label's line leaves it. The labels do not move, so this is measured again
  // only when the stage changes size, the columns change sides, or now and then for a late font.
  measureEdges(layer,width,height,now){
    const frame=layer.getBoundingClientRect(),edges=new Map();
    for(const part of this.parts){
      const label=this.labels.get(part.id);if(!label?.line)continue;
      const box=label.node.getBoundingClientRect(),left=label.node.parentNode.parentNode.dataset.screen==='left';
      edges.set(part.id,{left,x:(left?box.right:box.left)-frame.left,y:(box.top+box.bottom)/2-frame.top});
    }
    // The airframe is drawn in a frame of its own between the columns: its points are moved by where that frame stands.
    const drawn=this.$('preview')?.getBoundingClientRect?.()??frame;
    this.edges={width,height,until:now+1000,edges,offset:{x:drawn.left-frame.left,y:drawn.top-frame.top}};
  }
  // The instruments panel was opened or shut since the readings were set out.
  inspectorMoved(){return (this.panels?.isOpen('instruments')??false)!==this.inspecting;}
  // Called once a frame by the aircraft view: each line follows its part as the airframe moves.
  placeParts(){
    if(!this.dialog)return;
    if(this.inspectorMoved())this.syncParts();
    const layer=this.part('callouts'),width=layer.clientWidth,height=layer.clientHeight,now=this.window?.performance?.now?.()??0;
    const lined=this.parts.filter(part=>part.side);
    const points=width>=NARROW?this.preview?.project?.(lined)??[]:[];
    layer.dataset.narrow=String(width<NARROW);
    const facing=facingOf(points,lined,this.facing);
    if(facing!==this.facing)this.faceColumns(facing);
    if(!this.edges||this.edges.width!==width||this.edges.height!==height||now>this.edges.until)this.measureEdges(layer,width,height,now);
    const {x:dx,y:dy}=this.edges.offset;
    const at=new Map(points.map(point=>[point.id,{x:point.x+dx,y:point.y+dy}]));
    for(const part of lined){
      const label=this.labels.get(part.id),point=at.get(part.id),edge=this.edges.edges.get(part.id);
      if(!label?.line)continue;
      const drawn=point&&edge?`${edge.left?1:0}|${edge.x.toFixed(0)}|${edge.y.toFixed(0)}|${point.x.toFixed(1)}|${point.y.toFixed(1)}`:'';
      if(drawn===label.drawn)continue;
      label.drawn=drawn;
      if(!drawn){label.line.setAttribute('d','');label.dot.setAttribute('r','0');continue;}
      label.line.setAttribute('d',`M${edge.x.toFixed(1)} ${edge.y.toFixed(1)}H${(edge.x+(edge.left?ELBOW:-ELBOW)).toFixed(1)}L${point.x.toFixed(1)} ${point.y.toFixed(1)}`);
      label.dot.setAttribute('r','3.5');label.dot.setAttribute('cx',point.x.toFixed(1));label.dot.setAttribute('cy',point.y.toFixed(1));
    }
  }

  // The receiver's own wording, in the words this page uses for the same things.
  paint(){
    super.paint();
    if(!this.dialog||!this.state)return;
    const s=this.state,udp=this.transport()==='mavlink_udp',words=text=>udp?text.replaceAll('TCP','UDP'):text;
    this.paintChip();
    // One action at a time: start while the receiver is off, stop while it is on.
    this.dialog.dataset.receiver=s.enabled?'on':'off';
    this.$('start').hidden=Boolean(s.enabled);this.$('stop').hidden=!s.enabled;
    this.text(this.$('flow-tcp'),words(this.$('flow-tcp').textContent));
    // The chip already says off and waiting; the strip adds only who is sending and when.
    const age=Number.isFinite(s.age_seconds)?`마지막 패킷 ${s.age_seconds.toFixed(1)}초 전`:'패킷 없음';
    const flow=s.enabled&&s.connected?[s.peer,age,s.errors?`오류 ${s.errors}`:null].filter(Boolean).join(', '):'';
    this.text(this.$('flow-state'),flow);this.$('flow-state').title=flow;
    this.paintTransport();
    if(this.parts.length!==partsOf(this.$('asset').value,this.transport()).length||this.inspectorMoved())this.syncParts();else this.paintParts();
    this.paintInstruments();
    this.paintStreams();
  }
  // Where the receiver stands in one word; its tone says the same and no more. What an action met is said once, by
  // the error line at the top of the ground (twinning_test_panel.js say()).
  paintChip(){
    const chip=this.$('status');if(!chip)return;
    const status=receiverStatus(this.state);
    this.text(chip,status.text);chip.dataset.tone=status.tone;if(chip.title)chip.title='';
  }
  // A receiver that does not answer is a link that failed: said once, by the chip, the reason on hover. The error
  // line is left to what an action met.
  say(error,options){
    super.say(error,options);
    if(!this.dialog)return;
    if(this.failure?.until==='answer')this.unanswered();else this.paintChip();
  }
  unanswered(){
    const chip=this.$('status'),line=this.$('error');if(!chip)return;
    this.text(chip,'연결 실패');chip.dataset.tone='danger';chip.title=this.failure?.line||'수신부 응답 없음';
    if(line?.textContent){line.textContent='';line.title='';}
  }
  // A button that cannot be pressed says why on hover (DESIGN.md 버튼과 상태).
  buttons(){
    super.buttons();
    if(!this.dialog)return;
    const start=this.$('start'),calibrate=this.$('calibrate');
    start.title=start.disabled&&!this.busy?(!this.$('mode').checked?'시험 모드 켜기 필요':!this.$('asset').value?'시험 비행체 없음':''):'';
    calibrate.title=calibrate.disabled&&!this.busy?'자세 수신 중에만 설정':'지금 받은 자세를 모델의 수평 기준으로';
  }
  text(node,value){if(node&&node.textContent!==value)node.textContent=value;}
  // Name and value pairs, written only where they changed.
  pairs(list,rows){
    if(list.children.length!==rows.length*2)list.replaceChildren(...rows.flatMap(()=>[this.el('dt'),this.el('dd')]));
    rows.forEach(([name,value],k)=>{this.text(list.children[k*2],name);this.text(list.children[k*2+1],value);});
  }
  // The instruments show only the sensors that have been heard; with none, one line says so.
  paintInstruments(){
    const s=this.state,f=(value,digits=1)=>Number.isFinite(value)?value.toFixed(digits):'—';
    const attitude=s.attitude,acceleration=s.acceleration,heard={};
    for(const name of ['attitude','acceleration','gps'])heard[name]=Boolean(s[name])||this.sensorStatus(name)!=='waiting';
    for(const name of ['attitude','acceleration','gps'])this.part(`${name}-card`).hidden=!heard[name];
    this.part('instruments-empty').hidden=Object.values(heard).some(Boolean);
    this.part('horizon-box').dataset.live=!attitude?'false':this.sensorStatus('attitude')==='stale'?'stale':'true';
    const raw=[attitude?.roll_deg,attitude?.pitch_deg,attitude?.yaw_deg],applied=attitude&&Array.isArray(s.applied_rpy_deg)?s.applied_rpy_deg:null;
    const rows=[['롤',`${f(raw[0])}°`],['피치',`${f(raw[1])}°`],['요',`${f(raw[2])}°`]];
    // The airframe is drawn from the attitude after the reference and nose corrections; said only when they change it.
    if(applied?.some((value,k)=>Number.isFinite(value)&&Number.isFinite(raw[k])&&Math.abs(value-raw[k])>.05))
      rows.push(['모델 적용',applied.map(value=>`${f(value)}°`).join(' ')]);
    this.pairs(this.part('attitude'),rows);
    this.pairs(this.part('acceleration'),[['X',f(acceleration?.x_mps2,2)],['Y',f(acceleration?.y_mps2,2)],['Z',f(acceleration?.z_mps2,2)]]);
    this.text(this.part('acceleration-note'),`FRD, m/s²${acceleration?`, 중력 ${acceleration.includes_gravity?'포함':'제외'}`:''}`);
    // The last minute, under the panel's own name: each chart's scale beside its heading, one line while there is none.
    let charted=false;
    for(const [name,unit] of [['attitude','°'],['acceleration',' m/s²']]){
      const extent=chartExtent(this.history,name);charted||=extent!==null;
      this.text(this.part(`${name}-scale`),extent===null?'':`±${extent.toFixed(1)}${unit}`);
    }
    this.part('history-empty').hidden=charted;
  }
  paintStreams(){
    const s=this.state,rows=streamRows(s),box=this.part('streams'),f=(value,digits=1)=>Number.isFinite(value)?value.toFixed(digits):'—';
    // How many of the streams are arriving is the panel's figure, beside its name.
    this.panels?.setMeta('received',`${rows.filter(row=>row.status==='receiving').length} / ${rows.length}`);
    const key=rows.map(row=>`${row.name}|${row.status}|${row.rate}|${row.age}`).join();
    if(key!==this.streamsKey){
      this.streamsKey=key;
      box.replaceChildren(...rows.map(row=>{
        const line=this.el('div');line.className='lts-stream';line.dataset.status=row.status;
        line.append(this.el('span',row.name),this.el('small',row.rate),this.el('small',row.age));
        return line;
      }));
    }
    const count=value=>Number.isFinite(value)?value.toLocaleString('ko-KR'):'0';
    this.pairs(this.part('metrics'),[['수신율',`${f(s.receive_hz)} Hz`],['처리량',`${f(s.receive_bytes_per_second)} B/s`],['수락',count(s.count)],
      ['순번 / 누락',`${s.raw?.seq??'—'} / ${count(s.sequence_gaps)}`],['수신 바이트',count(s.received_bytes)],['오류',count(s.errors)]]);
    const facts=systemFacts(s);
    this.part('system-card').hidden=!facts.length;
    this.pairs(this.part('system'),facts);
  }

  // ---- the life of a studio page
  async start(){
    await this.style(this.document);
    await this.open();
    return this;
  }
  // Coming back from the mode cards the page is built again from what the receiver says now.
  // The shell also calls this when the theme changes, which is when the ground changes too.
  activate(){
    if(!this.dialog){void this.open();return;}
    this.preview?.setBackground?.(this.ground());
  }
  // Leaving for the mode cards takes the page down and leaves the receiver as it is: the
  // monitoring page watches the same one. What this page started is remembered, so that it
  // can still be stopped when the browser page itself goes away.
  deactivate(){
    if(!this.dialog)return;
    if(this.operationId||this.state?.enabled)this.started={operationId:this.operationId??null};
    else this.started=null;
    this.teardown();
  }
  // The browser page is going: a port this page opened is not left listening behind it.
  destroy(){
    if(this.dialog)this.deactivate();
    if(!this.started)return;
    this.beacon('/api/twinning-test/stop'+(globalThis.aerodtWorkspace?'?adt_workspace='+globalThis.aerodtWorkspace:''),new Blob([JSON.stringify({operation_id:this.started.operationId})],{type:'application/json'}));
    this.started=null;
  }
}
