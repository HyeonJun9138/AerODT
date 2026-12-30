// Existing satellite telemetry/catalog presentation, not a new orbit engine.
// Each work window holds names, values and states only: the window's own title says what it is,
// and what a value means is its tooltip. Its look is in space_view.css with the map's other tools.
// A window is as tall as what it shows (no empty box under it), up to the height given here.
import {ensureSpaceViewStyle} from './space_view.js';
import {contentHeight} from '../../../../platform/web/window_layout.js';

// The same names as the tools that open them in the frame's bar (DESIGN.md 글: no English beside or for Korean).
const TITLES={live:'실시간 위성',library:'라이브러리',simulation:'임무계획',prediction:'예측',analysis:'분석',stakeholders:'이해관계자'};
// The most a window may take: the library's list scrolls inside it, so that on a 720 px screen it fits under the others.
const SIZES={live:{width:380,height:240},library:{width:380,height:320}};
// A tool not built for satellites yet says so in one line, in a window no bigger than that line.
const PLANNED_SIZE={width:280,height:120};
// The rail button a tool's window belongs to: the frame's bar presses it and shows its marks (shell/app_topbar.js).
const buttonOf=(document,kind)=>document.getElementById?.(`mode-${kind}`)??null;
// The button is marked while its window is in sight, as UAM's work window marks its own (main_workspace.js). Only what
// changes is written: the bar watches these marks.
function markButton(button,open){
  if(!button)return;
  if(button.getAttribute('aria-expanded')!==String(open))button.setAttribute('aria-expanded',String(open));
  if(open){if(button.getAttribute('data-work-active')!=='true')button.setAttribute('data-work-active','true');}
  else if(button.getAttribute('data-work-active')!==null)button.removeAttribute('data-work-active');
}
const SAMPLED='지구 전체 시야에서는 위성 일부만 표시, 확대하면 그 지역 하늘의 위성 수신, 고른 위성은 항상 수신';
// A source by its name (CelesTrak is the provider's own), not by its id.
const SOURCE_NAMES={celestrak:'CelesTrak',satellite:'위성 자료'};
// A source's state in the status words of DESIGN.md 글, for every status the server sends (application.py SourceStatus:
// ready, stale, connecting, waiting, paused, stopped, disabled, error). One it does not know is '—', the word on hover.
const SOURCE_STATES={ready:['수신 중','ok'],live:['수신 중','ok'],ok:['수신 중','ok'],fresh:['수신 중','ok'],stale:['저장 자료','info'],cached:['저장 자료','info'],
  error:['연결 실패','danger'],failed:['연결 실패','danger'],offline:['연결 실패','danger'],stopped:['연결 실패','danger'],disabled:['연결 필요','caution'],
  connecting:['대기','idle'],waiting:['대기','idle'],idle:['대기','idle'],paused:['일시정지','idle']};
// A source the server has stopped asking (the provider's answer will not change by asking again) waits for a person:
// 재연결 beside its state is that person's word, and asks once more (POST /api/library/sources/<id>/retry).
const RETRY_STATES=new Set(['stopped']);
// `dissolve`: the picture as it was fades over the whole Earth (a short cut, never a long flight back), the way a
// pressed satellite is reached (globe.js focusSatellite).
export function earthView(globe,{dissolve=false}={}){
  globe.motion?.cancel();globe.stopTracking();
  if(dissolve)globe.holdPicture?.(null,{bounds:[100,600],fadeMs:320,report:false,maxWidth:globe.handheld?1024:4096,needsModel:false});
  globe.viewer.camera.setView({destination:globe.C.Cartesian3.fromDegrees(127,20,22000000),orientation:{heading:0,pitch:-Math.PI/2,roll:0}});
  globe.viewer.scene.requestRender();
}
function utcText(seconds){
  if(!Number.isFinite(seconds))return null;
  const iso=new Date(seconds*1000).toISOString();
  return `${iso.slice(0,10)} ${iso.slice(11,19)} UTC`;
}
export class SatelliteWorkspace {
  // retry(id): asks the server to ask a stopped source again; without one the window only says the state.
  constructor({document,workspace,retry=null}){
    Object.assign(this,{document,workspace,retry});this.rows=new Map();this.count=0;this.time=null;this.sources=[];this.assets=[];
    // The live window's rows as last written (per window body), and the source a press is being sent for.
    this.written=new WeakMap();this.retrying=null;this.retryError=null;
  }
  observe(snapshot){
    // Retain only small display summaries, never another entity state store.
    this.count=snapshot.entities.filter(e=>e.kind==='satellite').length;
    // How many the server holds when it sent this view a share (satellite_detail.py).
    this.total=Number.isFinite(snapshot.detail?.satellite?.total)?snapshot.detail.satellite.total:this.count;
    this.time=snapshot.state_time;this.sources=snapshot.sources??[];
    if(Date.now()-(this.paintedAt??0)<1000)return;
    this.paintedAt=Date.now();for(const row of this.rows.values())if(this.inSight(row))this.paint(row);
  }
  setAssets(catalog){this.assets=(catalog?.assets??[]).filter(a=>a.kind==='satellite');for(const row of this.rows.values())this.paint(row);}
  // Each press of a tool's button: the first opens its window, a second puts it away (as UAM's tools do), and a window
  // that was minimised comes back.
  open(kind){
    if(!TITLES[kind])return;
    const known=this.rows.get(kind);
    if(known){
      if(this.inSight(known))this.dismiss(known);
      else{this.workspace.reveal(known.node);this.paint(known);this.mark(known);}
      return;
    }
    ensureSpaceViewStyle(this.document);
    const created=this.workspace.create({kind:`satellite-${kind}`,label:TITLES[kind],...(SIZES[kind]??PLANNED_SIZE),onClose:()=>this.forget(kind)});
    const body=this.document.createElement('section');body.className='sat-ws';created.node.append(body);
    const row={...created,kind,body};this.rows.set(kind,row);
    this.watch(row);this.paint(row);this.mark(row);
  }
  // The same content in a place of the page (map_bar.js) instead of a window: painted once a second as the windows are.
  place(kind,body){
    ensureSpaceViewStyle(this.document);
    const row={kind,body,placed:true};this.rows.set(kind,row);this.draw(row);
  }
  leave(kind){if(this.rows.get(kind)?.placed)this.rows.delete(kind);}
  // In sight: open and not minimised (window_workspace.js keeps both on the window's entry).
  inSight(row){const entry=row?.entry??{};return entry.open!==false&&!entry.minimized&&entry.shell?.hidden!==true;}
  mark(row){markButton(buttonOf(this.document,row.kind),this.rows.get(row.kind)===row&&this.inSight(row));}
  // The window's own minimise, and its tab on the shelf, change what is in sight: the button follows them.
  watch(row){
    const Observer=this.document.defaultView?.MutationObserver,shell=row.entry?.shell;
    if(!Observer||!shell)return;
    row.watch=new Observer(()=>this.mark(row));row.watch.observe(shell,{attributes:true,attributeFilter:['hidden']});
  }
  // Put away the way its × does (window_workspace.js close, which calls forget).
  dismiss(row){
    if(typeof this.workspace.close==='function'&&row.entry?.shell)this.workspace.close(row.entry);
    else this.forget(row.kind);
  }
  forget(kind){
    const row=this.rows.get(kind);if(!row)return;
    const focused=Boolean(row.entry?.shell?.contains?.(this.document.activeElement));
    this.rows.delete(kind);row.watch?.disconnect();
    this.workspace.release?.(row.node);row.node.remove();
    const button=buttonOf(this.document,kind);markButton(button,false);
    // A focus that was in the window goes back to the tool that opened it (in the bar while the bar stands).
    if(focused)button?.focus?.({preventScroll:true});
  }
  // As tall as what the window shows, within the height it was given (window_workspace.js fitHeight).
  fit(row){if(row.node&&row.body)this.workspace.fitHeight?.(row.node,contentHeight(row.body));}
  paint(row){this.draw(row);this.fit(row);}
  repaint(kind){const row=this.rows.get(kind);if(row&&this.inSight(row))this.paint(row);}
  // One press: the server clears the stop and asks the provider once more (never inside the provider's own interval);
  // what the provider answers comes back as the source's state. A press that could not be sent is on the button's hover.
  async reconnect(id){
    if(this.retrying||!this.retry)return;
    this.retrying=id;this.retryError=null;this.repaint('live');
    try{
      await this.retry(id);
      // Until the next snapshot says so itself: the server is asking again.
      this.sources=this.sources.map(source=>source.id===id?{...source,status:'connecting',message:'다시 연결 중'}:source);
    }catch(error){this.retryError=error?.message||'재연결 요청 실패';}
    finally{this.retrying=null;this.repaint('live');}
  }
  // Name and value rows ([label, text or a function that builds the value, the value cell's hover, what the row shows]).
  // The rows stay from one second to the next and only a row whose content changed is written again, so a button in a
  // row is still the same button a second later: a press that straddles a repaint lands, and focus stays on it.
  write(body,facts,e){
    const shows=([,value,props={},key])=>key??`${value}\u0001${props.title??''}`;
    const fill=(cell,[,value,props={}])=>{
      if(props.title)cell.setAttribute('title',props.title);else cell.removeAttribute('title');
      if(typeof value==='string')cell.textContent=value;else cell.replaceChildren(value());
    };
    const kept=this.written.get(body);
    if(kept&&body.children[0]===kept.list&&kept.labels.length===facts.length&&facts.every(([label],at)=>kept.labels[at]===label)){
      facts.forEach((fact,at)=>{const now=shows(fact);if(kept.shown[at]===now)return;kept.shown[at]=now;fill(kept.cells[at],fact);});
      return;
    }
    const list=e('dl',undefined,{class:'adt-kv sat-ws__facts'}),cells=[];
    for(const fact of facts){const cell=e('dd');fill(cell,fact);list.append(e('dt',fact[0]),cell);cells.push(cell);}
    body.replaceChildren(list);
    this.written.set(body,{list,cells,labels:facts.map(fact=>fact[0]),shown:facts.map(shows)});
  }
  draw({kind,body}){
    const e=(tag,text,props={})=>{const n=this.document.createElement(tag);if(text!==undefined)n.textContent=text;
      for(const [name,value] of Object.entries(props))if(value!==undefined&&value!==null)n.setAttribute(name,String(value));return n;};
    if(kind==='live'){
      const sampled=this.total>this.count;
      const shown=`${this.count.toLocaleString('ko-KR')}개`+(sampled?` / 전체 ${this.total.toLocaleString('ko-KR')}개`:'');
      const facts=[['표시 위성',shown,sampled?{title:SAMPLED}:{}],['상태 시각',utcText(this.time)??'수신 대기']];
      for(const source of this.sources.filter(s=>['celestrak','satellite'].includes(s.id))){
        const known=Object.hasOwn(SOURCE_STATES,source.status??''),[word,tone]=known?SOURCE_STATES[source.status]:['—','idle'];
        const title=[source.message,known?'':source.status].filter(Boolean).join(', ');
        // When the orbits now on the map were received: while a source is not answering, the map is drawn from that copy.
        const received=utcText(source.updated_at);
        if(received)facts.push(['자료 수신',received]);
        const busy=this.retrying===source.id,offered=Boolean(this.retry)&&(busy||RETRY_STATES.has(source.status));
        const state=()=>{
          const chip=e('span',busy?'대기':word,{class:'adt-chip','data-tone':busy?'idle':tone,title:title||undefined});
          if(!offered)return chip;
          const button=e('button','재연결',{type:'button',class:'adt-btn adt-btn--s',title:this.retryError??undefined});
          button.disabled=busy;button.onclick=()=>void this.reconnect(source.id);
          const group=e('span',undefined,{class:'sat-ws__state'});group.append(chip,button);return group;
        };
        // The key is everything the row shows: an unchanged row keeps its nodes (the button stays the same button).
        facts.push([SOURCE_NAMES[source.id]??source.id,state,{},[word,tone,title,offered,busy,this.retryError??''].join('\u0001')]);
      }
      this.write(body,facts,e);
    }else if(kind==='library'){
      const head=e('header',undefined,{class:'sat-ws__head'});
      head.append(e('h3','위성 시각 모델'),e('span','읽기 전용',{class:'sat-ws__tag',title:'라이브러리의 위성 모델은 여기서 변경 불가'}));
      const list=e('ul',undefined,{class:'sat-ws__list'});
      for(const asset of this.assets)list.append(e('li',asset.title??asset.asset_id,{title:asset.asset_id??undefined}));
      body.replaceChildren(head,this.assets.length?list:e('p','위성 모델 없음',{class:'sat-ws__empty'}));
    }else{
      // Not built for this domain yet; nothing of UAM stands in for it. One line in the shared planned state's look.
      body.replaceChildren(e('span','준비 중',{class:'adt-state','data-state':'planned',title:`${TITLES[kind]}: 위성 도메인에 아직 없음`}));
    }
  }
  destroy(){
    for(const row of this.rows.values()){if(row.placed)continue;row.watch?.disconnect();this.workspace.release?.(row.node);row.node.remove();markButton(buttonOf(this.document,row.kind),false);}
    this.rows.clear();
  }
}
