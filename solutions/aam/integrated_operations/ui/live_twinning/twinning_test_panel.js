// Opt-in standalone inspection of one sender. No live entity or flight command writes.
// The receiver is shown in a frame: the dialog below (기체 연결 시험, opened from Live Twinning), or a
// page that supplies its own frame with the same data-tt names (link_test_studio.js, 동기화 설정).
import {iconSvg} from '../../../../../platform/web/shell/icons.js';

export const frdToPreviewQuaternion=([w,x,y,z])=>[w,x,-y,-z];
export const newOperationId=(crypto=globalThis.crypto)=>Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
// Where the receiver stands, in the status words the 동기화 설정 page's chip uses (link_test_parts.js receiverStatus).
// 시험 모드 is said by its own switch beside the chip, so the chip does not say it again.
export function statusLabel(s){
  if(!s.enabled)return '수신 꺼짐';
  if(!s.connected)return '연결 대기';
  const statuses=s.sensors?Object.values(s.sensors).map(sensor=>sensor.status):[s.status];
  return statuses.includes('receiving')?'수신 중':statuses.includes('stale')?'수신 중단':'센서 대기';
}
// The chip's tone for that word (design_system .adt-chip data-tone): off is idle, arriving is ok, anything short of it caution.
export function statusTone(s){
  if(!s.enabled)return 'idle';
  return statusLabel(s)==='수신 중'?'ok':'caution';
}

// What went wrong, as one short line of the screen's own words. The receiver answers with a code
// (already_listening), the system with a sentence of its own (a port that cannot be bound), the
// browser with English (Failed to fetch): the line says what it means, the tooltip keeps the words.
const REFUSALS={already_listening:'이미 수신 중',start_cancelled:'취소된 시작 요청',unknown_transport:'수신 방식 확인 필요',
  invalid_host:'수신 IP 확인 필요',port_must_be_1024_to_65535:'포트는 1024~65535',unknown_aircraft_asset:'시험 비행체 확인 필요',
  unknown_device:'보내는 기기 없음',fresh_attitude_required:'자세 수신 중에만 기준 설정',same_origin_required:'이 화면에서만 조작 가능'};
export function errorLine(detail){
  const text=String(detail??'').trim();
  if(!text)return '';
  if(Object.hasOwn(REFUSALS,text))return REFUSALS[text];
  if(/errno|bind|in use/i.test(text))return '포트 열기 실패';
  if(/octet|ipv4|permitted in/i.test(text))return '수신 IP 확인 필요';
  if(/time(d)? ?out|abort|failed to fetch|networkerror|load failed/i.test(text))return '수신부 응답 없음';
  return /[가-힣]/.test(text)?text:'수신부 요청 실패';
}
// The receiver's state as far as an error can be about it: what it listens on, for which model, whom it follows.
export const receiverKey=s=>s?[s.enabled,s.connected,s.transport,s.host,s.port,s.asset_id,s.session_id,s.selected_device].join('|'):'';

export class TwinningTestPanel {
  constructor({document=globalThis.document,fetch=(...args)=>globalThis.fetch(...args),
    beacon=(...args)=>globalThis.navigator?.sendBeacon?.(...args),
    loadPreview=()=>import('/visualization/twinning_map.js')}={}){
    Object.assign(this,{document,fetch,beacon,loadPreview});this.generation=0;this.assetGeneration=0;this.controlRevision=0;
  }
  el(tag,text){const n=this.document.createElement(tag);if(text)n.textContent=text;return n;}
  async api(action,body){
    const r=await this.fetch('/api/twinning-test'+(action?'/'+action:''),{
      method:action?'POST':'GET',headers:action?{'Content-Type':'application/json'}:{},
      ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(5000)});
    const value=await r.json();if(!r.ok)throw Error(value.error||'수신부 요청 실패');return value;
  }
  // The dialog's frame (twinning_test_panel.css, every rule under .tt-dialog). One bar: the name and the aircraft, then
  // 연결 설정, where the receiver stands, 시험 모드, the two actions and ×. Under it the map fills the dialog with its tools
  // at its top left and its credits at its foot; the instruments beside it; the way the data came and the last minute
  // under both. Explanations are tooltips (DESIGN.md 글); the parts the receiver writes keep their data-tt names.
  // The name takes the focus the dialog is opened with: showModal() would give it to the aircraft select, ringed even
  // after a mouse click; from the name, Tab goes on to the controls.
  frame(){
    const d=this.el('dialog');d.className='tt-dialog';
    d.setAttribute('aria-label','기체 연결 시험');
    d.innerHTML=`<header class="tt-head">
        <h2 class="tt-title" tabindex="-1" autofocus>기체 연결 시험</h2>
        <select class="adt-select adt-select--s tt-asset" data-tt="asset" aria-label="시험 비행체" title="시험 비행체"></select>
        <span class="tt-head__spacer"></span>
        <details class="tt-settings"><summary class="adt-btn adt-btn--quiet adt-btn--s" title="수신 IP, 포트, 모델 기수 정렬">연결 설정${iconSvg('down',{size:16})}</summary>
          <div class="tt-settings__body">
            <label class="tt-field"><span>수신 IP</span><input class="adt-input adt-input--s" data-tt="host" value="0.0.0.0" aria-label="수신 IP" title="0.0.0.0: 이 PC의 모든 IPv4 주소. 보내는 PC에는 이 PC의 LAN IP 입력. 암호화와 인증 없음, 믿을 수 있는 내부망 전용"></label>
            <label class="tt-field"><span>TCP 포트</span><input class="adt-input adt-input--s" data-tt="port" type="number" min="1024" max="65535" value="5005" aria-label="TCP 포트"></label>
            <label class="tt-field"><span>모델 기수 정렬</span><select class="adt-select adt-select--s" data-tt="mount" aria-label="모델 기수 정렬"><option value="0">기본</option><option value="90">+90°</option><option value="180">180°</option><option value="270">−90°</option></select></label>
            <button type="button" class="adt-btn adt-btn--s" data-tt="calibrate" title="지금 받은 자세를 모델의 수평 기준으로">현재 자세를 기준으로</button>
          </div></details>
        <span class="tt-divider" aria-hidden="true"></span>
        <span class="adt-chip tt-status" data-tt="status" data-tone="idle" role="status">확인 중</span>
        <label class="adt-check tt-mode" title="켜면 수신 시작 가능, 끄면 수신 중지"><input data-tt="mode" type="checkbox"><span>시험 모드</span></label>
        <button type="button" class="adt-btn adt-btn--primary adt-btn--s" data-tt="start">수신 시작</button>
        <button type="button" class="adt-btn adt-btn--s" data-tt="stop">중지</button>
        <button type="button" class="adt-btn adt-btn--quiet adt-btn--s adt-icon-btn" data-tt="close" aria-label="닫기" title="닫고 수신 중지">${iconSvg('close',{size:16})}</button>
      </header>
      <div class="tt-main">
        <section class="tt-stage" aria-label="GPS 위치와 3D 모델">
          <div class="tt-preview" data-tt="preview"></div>
          <div class="tt-overlay"><div class="tt-map-tools">
            <button type="button" class="adt-btn adt-btn--s adt-icon-btn" data-tt="camera" aria-label="현재 GPS 위치로" title="현재 GPS 위치로">${iconSvg('locate',{size:16})}</button>
            <select class="adt-select adt-select--s" data-tt="view" aria-label="지도 시점" title="지도 시점"><option value="locked">기체 확대 고정</option><option value="follow">기체 추적</option><option value="free">자유 시점</option><option value="top">위에서 보기</option></select>
            <div class="tt-devices" data-tt="devices" role="group" aria-label="보내는 기기"></div>
            <span class="tt-map-state" data-tt="gps-map-status" role="status">GPS 대기</span>
            <span class="tt-map-state" data-tt="model-status" role="status"></span>
          </div>
          <p class="tt-error" data-tt="error" role="alert"></p></div>
          <div class="tt-credits"><div class="tt-credits__engine" data-tt="engine-credit"></div>
            <details class="adt-sources tt-sources"><summary title="지도와 모델 출처">출처</summary><div class="tt-credits__list"><p class="tt-credits__model" data-tt="credit"></p><ul class="tt-credits__providers"></ul></div></details></div>
        </section>
        <aside class="tt-instruments" aria-label="센서">
          <section class="tt-card"><h3>자세 <span data-tt="attitude-status"></span></h3>
            <div class="tt-attitude"><div class="tt-horizon"><div class="tt-horizon-plane" data-tt="horizon"><div class="tt-sky"></div><div class="tt-ground"></div></div>
                <svg class="tt-horizon-reference" viewBox="0 0 64 64" aria-hidden="true"><path d="M12 32h15l5 5 5-5h15"/><circle cx="32" cy="32" r="1.6"/></svg>
                <span class="tt-horizon-wait" data-tt="horizon-wait">센서 대기</span></div>
              <div class="tt-axis-values" data-tt="attitude-values">—</div></div>
            <div class="tt-applied" data-tt="applied" title="계기는 받은 자세, 모델은 기준 보정을 적용한 자세"></div></section>
          <section class="tt-card"><h3>가속도 <span data-tt="acceleration-status"></span></h3>
            <div class="tt-accel-values" data-tt="acceleration-values">—</div><small class="tt-card__note" data-tt="acceleration-frame">FRD, m/s²</small></section>
          <section class="tt-card"><h3>GPS <span data-tt="gps-status"></span></h3><dl class="adt-kv tt-kv" data-tt="gps-values"></dl></section>
        </aside>
      </div>
      <section class="tt-telemetry" aria-label="수신 경로와 최근 60초">
        <div class="tt-flow"><h3 title="보내는 쪽(아이폰, 중계)의 내부 상태는 보이지 않음, 실제 운항 상태는 바뀌지 않음">수신 경로</h3>
          <div class="tt-flow-nodes" data-tt="flow-nodes" data-pulse="none"><span data-tt="flow-tcp">TCP 대기</span><b aria-hidden="true">→</b><span data-tt="flow-parse">정상해석 대기</span><b aria-hidden="true">→</b><span data-tt="flow-twin">트윈 표시 대기</span></div>
          <span class="tt-flow-state" data-tt="flow-state"></span><span class="tt-history-status" data-tt="history-status"></span></div>
        <div class="tt-charts">
          <div class="tt-chart-card"><h3>자세 추이<small>최근 60초, °</small><b class="tt-series-0">롤</b><b class="tt-series-1">피치</b><b class="tt-series-2">요</b></h3><div class="tt-chart" data-tt="attitude-chart"></div></div>
          <div class="tt-chart-card"><h3>가속도 추이<small>최근 60초, m/s²</small><b class="tt-series-0">X</b><b class="tt-series-1">Y</b><b class="tt-series-2">Z</b></h3><div class="tt-chart" data-tt="acceleration-chart"></div></div>
          <div class="tt-network"><div class="tt-metrics" data-tt="metrics"></div>
            <details class="tt-raw"><summary class="adt-btn adt-btn--quiet adt-btn--s">패킷과 연결 기록${iconSvg('down',{size:16})}</summary><div class="tt-raw__body"><pre data-tt="raw">—</pre><pre data-tt="events"></pre></div></details></div>
        </div>
      </section>`;
    // The dialog covers the sidebar's 출처, so it keeps its own (DESIGN.md 출처): Cesium's logo stays in sight beside it.
    const sources=d.querySelector?.('.tt-sources');
    sources?.addEventListener?.('toggle',()=>{if(sources.open)this.listCredits(d);});
    return d;
  }
  // What the dialog's 출처 opens: the model's own credit (written into `credit`), then each credit Cesium keeps for the
  // map, on screen or in the list behind its own link, copied as it opens. The logo stays where Cesium drew it.
  listCredits(d){
    const list=d.querySelector('.tt-credits__providers');if(!list)return;
    const credits=d.querySelectorAll('[data-tt="engine-credit"] .cesium-credit-textContainer>:not(.cesium-credit-delimiter),[data-tt="preview"] .cesium-credit-lightbox li');
    list.replaceChildren(...[...credits].filter(node=>node.textContent.trim()||node.querySelector('img')).map(node=>{
      const item=this.el('li');item.append(...[...node.childNodes].map(child=>child.cloneNode(true)));return item;
    }));
  }
  attach(d){this.document.body.append(d);d.addEventListener('cancel',e=>{e.preventDefault();void this.close();});}
  present(d){d.showModal();}
  detach(d){d.close();d.remove();}
  async open(){
    if(this.dialog){this.dialog.focus();return;}
    const generation=++this.generation,d=this.dialog=this.frame();
    this.attach(d);this.$=key=>this.place(d,key);
    if(this.$('close'))this.$('close').onclick=()=>void this.close();
    this.$('mode').onchange=()=>{if(!this.$('mode').checked)void this.control('stop');this.buttons();};
    this.$('start').onclick=()=>void this.control('start',{host:this.$('host').value.trim(),port:Number(this.$('port').value),asset_id:this.$('asset').value,
      ...(this.$('transport')?{transport:this.$('transport').value}:{})});
    this.$('stop').onclick=()=>void this.control('stop');
    this.$('calibrate').onclick=()=>void this.control('calibrate');
    this.$('asset').onchange=()=>void this.showAsset();
    this.$('mount').onchange=()=>this.applyPose();
    this.$('camera').onclick=()=>this.preview?.recenter?.();
    this.$('view').onchange=()=>this.preview?.setView?.(this.$('view').value);
    this.onPageHide=()=>this.pageHidden();
    globalThis.addEventListener?.('pagehide',this.onPageHide);
    this.present(d);this.buttons();
    try{
      const response=await this.fetch('/api/visual-assets',{signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error('모델 목록 수신 실패');
      const catalog=await response.json();if(generation!==this.generation)return;
      this.assets=(catalog.assets||[]).filter(a=>a.kind==='aircraft'&&a.uri?.startsWith('/visual-assets/'));
      for(const a of this.assets){const o=this.el('option',a.title||a.asset_id);o.value=a.asset_id;this.$('asset').append(o);}
      // A frame may name the model it starts with; without one it is the first in the list.
      const preferred=this.preferredAsset();
      if(preferred&&this.assets.some(a=>a.asset_id===preferred))this.$('asset').value=preferred;
      this.state=await this.api();if(generation!==this.generation)return;
      this.$('mode').checked=this.state.enabled;
      this.$('host').value=this.state.host;this.$('port').value=this.state.port;
      if(this.$('transport')&&this.state.transport)this.$('transport').value=this.state.transport;
      if(this.state.asset_id)this.$('asset').value=this.state.asset_id;
      this.paint();await this.showAsset();
    }catch(error){
      // Without the model list there is nothing to start with until the operator acts; a receiver that did not
      // answer is said until it does, and the model is drawn all the same (it needs the list, not the receiver).
      if(generation===this.generation){
        this.say(error,{until:this.assets?'answer':'action'});
        if(this.assets?.length&&!this.preview)void this.showAsset().catch(()=>{});
      }
    }
    if(generation===this.generation)void this.poll(generation);
  }
  // One short line for what went wrong, the receiver's own words in its tooltip. It stays until what it was about
  // has passed (2026-11-23: a failed start was wiped by the next reading, 50 ms later): `answer` until the receiver
  // answers again, `change` until its state is another one, `action` until an action of the operator's goes through.
  say(error,{until='change'}={}){
    const node=this.$('error');
    if(!error){this.failure=null;if(node){node.textContent='';node.removeAttribute?.('title');}return;}
    const detail=String(error?.message??error);
    this.failure={until,key:receiverKey(this.state),line:errorLine(detail),detail};
    if(node){node.textContent=this.failure.line;node.title=detail;}
  }
  // Whether what the error was about has passed, now that the receiver has answered with `s`.
  settled(s){
    const failure=this.failure;
    return Boolean(failure)&&(failure.until==='answer'||(failure.until==='change'&&receiverKey(s)!==failure.key));
  }
  // The receiver did not answer: said in the status as well, until it does, in the word the 동기화 설정 page's chip uses.
  unanswered(){const node=this.$('status');if(node){node.textContent='연결 실패';if(node.dataset)node.dataset.tone='danger';}}
  buttons(){
    if(!this.dialog)return;
    const enabled=!!this.state?.enabled,mode=this.$('mode').checked;
    for(const key of ['host','port','asset','transport'])if(this.$(key))this.$(key).disabled=enabled||this.busy;
    this.$('start').disabled=!mode||enabled||this.busy||!this.$('asset').value;
    this.$('stop').disabled=!enabled||this.busy;
    this.$('calibrate').disabled=!enabled||this.sensorStatus('attitude')!=='receiving'||this.busy;
    this.$('mode').disabled=!!this.busy;
  }
  async control(action,body){
    if(this.busy)return;this.controlRevision++;this.busy=true;this.buttons();
    if(action==='start'){this.operationId=newOperationId();body={...body,operation_id:this.operationId};}
    if(action==='stop')body={operation_id:this.operationId??null};
    try{this.state=await this.api(action,body);this.say(null);this.paint();return true;}
    catch(e){this.say(e,{until:'change'});if(this.state?.enabled)this.$('mode').checked=true;return false;}
    finally{this.busy=false;this.buttons();}
  }
  pageHidden(){
    if(this.operationId||this.state?.enabled)this.beacon('/api/twinning-test/stop'+(globalThis.aerodtWorkspace?'?adt_workspace='+globalThis.aerodtWorkspace:''),
      new Blob([JSON.stringify({operation_id:this.operationId??null})],{type:'application/json'}));
  }
  async poll(generation){
    if(generation!==this.generation)return;
    if(!this.busy){
      try{const revision=this.controlRevision,s=await this.api();if(generation!==this.generation)return;
        if(revision!==this.controlRevision){this.timer=setTimeout(()=>void this.poll(generation),50);return;}
        // A reading clears an error only once what it was about has passed, not because it came.
        if(this.settled(s))this.say(null);
        this.state=s;
        if(s.enabled&&s.asset_id!==this.$('asset').value){this.$('asset').value=s.asset_id;await this.showAsset();}
        void this.pollHistory();
        this.applyPose();if(!this.paintedAt||performance.now()-this.paintedAt>200)this.paint();
      }catch(e){if(generation===this.generation){this.say(e,{until:'answer'});this.unanswered();}}
    }
    if(generation===this.generation)this.timer=setTimeout(()=>void this.poll(generation),50);
  }
  sensorStatus(name){return this.state?.sensors?.[name]?.status||'waiting';}
  async pollHistory(now=performance.now()){
    if(this.historyBusy||(this.historyRequestedAt!=null&&now-this.historyRequestedAt<1000))return;
    this.historyRequestedAt=now;this.historyBusy=true;const generation=this.generation;
    try{
      const response=await this.fetch('/api/twinning-test/history',{method:'GET',signal:AbortSignal.timeout(5000)});
      if(!response.ok)throw Error('최근 60초 기록 조회 실패');
      const history=await response.json();if(generation!==this.generation)return;
      if(this.state?.session_id!=null&&history.session_id!==this.state.session_id)return;
      this.history=history;this.renderHistory();if(this.dialog)this.$('history-status').textContent='';
    }catch(e){
      if(generation!==this.generation||!this.dialog)return;
      const node=this.$('history-status'),detail=String(e?.message??'');
      node.textContent=/[가-힣]/.test(detail)?detail:'최근 60초 기록 조회 실패';node.title=detail;
    }
    finally{this.historyBusy=false;}
  }
  renderHistory(){
    if(!this.dialog)return;
    for(const name of ['attitude','acceleration']){
      const host=this.$(name+'-chart');host.replaceChildren();
      const rows=(this.history?.rows||[]).filter(r=>Array.isArray(r[name])&&r[name].every(Number.isFinite));
      if(!rows.length){host.append(this.el('span','실제 센서 샘플 대기'));continue;}
      const ns='http://www.w3.org/2000/svg',svg=this.document.createElementNS(ns,'svg');
      svg.setAttribute('viewBox','0 0 400 86');svg.setAttribute('preserveAspectRatio','none');svg.setAttribute('role','img');svg.setAttribute('aria-label',name==='attitude'?'최근 60초 수신 자세':'최근 60초 수신 가속도');
      const end=this.history.now_s, start=end-60, extent=Math.max(1,...rows.flatMap(r=>r[name].map(Math.abs)));
      for(const y of [10,40,70]){const line=this.document.createElementNS(ns,'path');line.setAttribute('d',`M32 ${y} H398`);line.setAttribute('stroke','#253b4b');line.setAttribute('class','tt-chart-grid');svg.append(line);}
      for(const [label,y] of [[extent.toFixed(1),12],['0',42],[(-extent).toFixed(1),72]]){const text=this.document.createElementNS(ns,'text');text.setAttribute('x','0');text.setAttribute('y',y);text.setAttribute('fill','#91a8b8');text.setAttribute('font-size','8');text.setAttribute('class','tt-chart-label');text.textContent=label;svg.append(text);}
      for(let axis=0;axis<3;axis++){
        let path='',previous=null;
        for(const row of rows){if(row.time_s<start||row.time_s>end)continue;const x=32+(row.time_s-start)/60*366,y=40-row[name][axis]/extent*30;
          path+=`${previous==null||row.time_s-previous>2?'M':'L'}${x.toFixed(2)} ${y.toFixed(2)} `;previous=row.time_s;}
        const line=this.document.createElementNS(ns,'path');line.setAttribute('d',path);line.setAttribute('stroke',['#61d8d3','#f4c879','#a99cff'][axis]);line.setAttribute('stroke-width','1.4');line.setAttribute('fill','none');line.setAttribute('class',`tt-chart-series tt-chart-series-${axis}`);svg.append(line);
      }
      for(const [label,x,anchor] of [['-60s',32,'start'],['-30s',215,'middle'],['지금',398,'end']]){const text=this.document.createElementNS(ns,'text');text.setAttribute('x',x);text.setAttribute('y','84');text.setAttribute('text-anchor',anchor);text.setAttribute('fill','#819bab');text.setAttribute('font-size','8');text.setAttribute('class','tt-chart-label');text.textContent=label;svg.append(text);}
      host.append(svg);
    }
  }
  // Who is sending. One chip per device: the pose views follow the selected
  // one, and the map draws all of them. With a single sender the row stays out
  // of the way, because there is nothing to choose between.
  paintDevices(s){
    const host=this.$('devices');if(!host)return;
    const devices=Array.isArray(s.devices)?s.devices:[];
    host.hidden=devices.length<2;
    if(host.hidden){host.replaceChildren();this.deviceKey='';return;}
    const key=devices.map(d=>`${d.device_id}:${d.status}:${d.connected}`).join('|')+`>${s.selected_device}`;
    if(key===this.deviceKey)return;
    this.deviceKey=key;
    host.replaceChildren(...devices.map(device=>{
      const chip=this.el('button',device.device_id);
      chip.type='button';chip.className='tt-device';
      chip.dataset.status=device.connected?device.status:'gone';
      chip.setAttribute('aria-pressed',String(device.device_id===s.selected_device));
      chip.title=`${device.device_id}, ${device.connected?'연결됨':'연결 끊김'}, 수신 ${device.count??0}건`;
      chip.onclick=()=>void this.chooseDevice(device.device_id);
      return chip;
    }));
  }
  async chooseDevice(deviceId){
    if(this.busy||deviceId===this.state?.selected_device)return;
    await this.control('select',{device_id:deviceId});
  }
  paint(){
    if(!this.dialog||!this.state)return;
    const s=this.state,f=(v,n=1)=>Number.isFinite(v)?v.toFixed(n):'—';this.paintedAt=performance.now();
    // Written only when it changes: the chip is a live region, and the same word is not said again five times a second.
    const chip=this.$('status'),label=statusLabel(s);if(chip.textContent!==label)chip.textContent=label;if(chip.dataset)chip.dataset.tone=statusTone(s);
    for(const name of ['attitude','acceleration','gps']){
      // A sensor gone quiet is said in the chip's word for it (수신 중단), its age beside it.
      const status=this.sensorStatus(name),node=this.$(name+'-status');node.textContent={receiving:'수신 중',stale:'수신 중단',waiting:'대기'}[status]+(Number.isFinite(s.sensors?.[name]?.age_seconds)?` ${s.sensors[name].age_seconds.toFixed(1)}s`:'');node.dataset.status=status;
    }
    // A sender with no height field is not a sender whose height is disputed:
    // the first is drawn on the ground and said so, the second keeps its last
    // position rather than being placed at a baseline nobody agreed.
    const noAltitude=s.gps!=null&&(s.gps.altitude_m===null||s.gps.altitude_m===undefined);
    // One short word on the map; what it means for where the model is drawn is its tooltip.
    const fix=this.sensorStatus('gps'),[where,why]=fix==='receiving'?(Number.isFinite(s.gps_height_above_start_m)?['GPS 수신 중','첫 유효 GPS 고도를 지면으로 둠']
      :noAltitude?['GPS 수신 중, 고도 없음','고도 미전송, 기본 표시 고도 300 m']:Number.isFinite(s.gps_origin_altitude_m)?['GPS 고도 기준 확인 필요','마지막 위치 유지']
      :['고도 기준 대기','건국대 기본 위치']):fix==='stale'?['GPS 수신 중단','마지막 위치 유지']:['GPS 대기','건국대 기본 위치 300 m'];
    const map=this.$('gps-map-status');map.textContent=where;map.title=why;
    const attitude=s.attitude;
    // The names and figures line up on a tab stop (twinning_test_panel.css tab-size).
    this.$('attitude-values').textContent=`롤\t${f(attitude?.roll_deg)}°\n피치\t${f(attitude?.pitch_deg)}°\n요\t${f(attitude?.yaw_deg)}°`;
    this.$('horizon').style.transform=attitude?`rotate(${-attitude.roll_deg}deg) translateY(${Math.max(-38,Math.min(38,attitude.pitch_deg))}px)`:'none';
    this.$('horizon-wait').textContent=!attitude?'센서 대기':this.sensorStatus('attitude')==='stale'?'수신 중단':'';
    this.$('applied').textContent=attitude?`모델 적용 ${(s.applied_rpy_deg||[]).map(v=>f(v)+'°').join(' / ')||'—'}`:'';
    const acc=s.acceleration;this.$('acceleration-values').textContent=`X  ${f(acc?.x_mps2,2)}    Y  ${f(acc?.y_mps2,2)}    Z  ${f(acc?.z_mps2,2)}`;
    this.$('acceleration-frame').textContent=`FRD, m/s²${acc?', 중력 '+(acc.includes_gravity?'포함':'제외'):''}`;
    const gps=s.gps,gpsHost=this.$('gps-values');gpsHost.replaceChildren();
    for(const [key,value] of [['위도',f(gps?.latitude_deg,6)+'°'],['경도',f(gps?.longitude_deg,6)+'°'],['수신 고도',f(gps?.altitude_m)+' m'+(gps?.altitude_reference==='msl'?' MSL':gps?.altitude_reference==='wgs84_ellipsoid'?' WGS84':' (기준 미상)')],['시작점 대비 높이',f(s.gps_height_above_start_m)+' m'],['최초 기준 고도',f(s.gps_origin_altitude_m)+' m'],['수평 / 수직 정확도',f(gps?.horizontal_accuracy_m)+' / '+f(gps?.vertical_accuracy_m)+' m']]){gpsHost.append(this.el('dt',key),this.el('dd',value));}
    this.paintDevices(s);
    const metrics=this.$('metrics');metrics.replaceChildren();
    // The same names as the 동기화 설정 page's 수신 통계 (link_test_studio.js paintStreams).
    for(const [key,value] of [['수신율',f(s.receive_hz)+' Hz'],['처리량',f(s.receive_bytes_per_second)+' B/s'],['수락',String(s.count??0)],['순번 / 누락',`${s.raw?.seq??'—'} / ${s.sequence_gaps??0}`],['수신 바이트',String(s.received_bytes??0)],['오류',String(s.errors??0)]]){const cell=this.el('div');cell.append(this.el('small',key),this.el('strong',value));metrics.append(cell);}
    const receiving=!!s.enabled&&!!s.connected&&Object.values(s.sensors||{}).some(sensor=>sensor.status==='receiving');
    const flow=this.$('flow-nodes'),sameSession=this.flowSession===s.session_id;
    if(receiving&&sameSession&&this.flowCount!=null&&s.count>this.flowCount){this.flowPulse=this.flowPulse==='a'?'b':'a';flow.dataset.pulse=this.flowPulse;}
    else if(!receiving||this.flowCount==null||!sameSession)flow.dataset.pulse='none';
    this.flowCount=s.count;this.flowSession=s.session_id;
    this.$('flow-tcp').textContent=s.enabled&&s.connected?'TCP 연결':'TCP 대기';this.$('flow-tcp').dataset.active=String(!!s.enabled&&!!s.connected);
    this.$('flow-parse').textContent=`정상해석 ${s.count??0}`;this.$('flow-parse').dataset.active=String(receiving);
    this.$('flow-twin').textContent=this.mapReady&&receiving?'트윈 표시 갱신':'트윈 표시 대기';this.$('flow-twin').dataset.active=String(!!this.mapReady&&receiving);
    // The chip already says off and waiting; the line adds only who is sending and when.
    this.$('flow-state').textContent=s.enabled&&s.connected?`${s.peer||'—'}, ${s.age_seconds==null?'패킷 없음':`마지막 패킷 ${f(s.age_seconds,1)}초 전`}`:'';
    this.$('raw').textContent=s.raw?JSON.stringify(s.raw,null,2):'수신 패킷 없음';
    this.$('events').textContent=(s.events||[]).slice(-8).reverse().map(e=>`${new Date(e.at_unix_ms).toLocaleTimeString()} ${e.message}`).join('\n');
    if(this.history?.session_id!==s.session_id){this.history=null;this.renderHistory();}
    this.buttons();
  }
  async showAsset(){
    const asset=this.assets?.find(a=>a.asset_id===this.$('asset').value);if(!asset)return;
    const generation=this.generation,assetGeneration=++this.assetGeneration;
    if(!this.preview){
      const C=globalThis.Cesium;if(!C){const node=this.$('model-status');node.textContent='지도 엔진 없음';node.title='새로고침 필요';return;}
      const {TwinningPreview}=await this.loadPreview();
      if(generation!==this.generation||assetGeneration!==this.assetGeneration)return;
      this.preview=new TwinningPreview(C,this.$('preview'),s=>{
        if(generation!==this.generation)return;
        this.mapReady=s==='ready';
        this.$('model-status').textContent=this.previewStatus(s);
        if(s==='ready')this.applyPose();
      },{creditContainer:this.$('engine-credit'),...this.previewOptions()});
    }
    this.$('credit').textContent=asset.attribution||'';
    this.preview.setView?.(this.$('view')?.value||'locked');
    await this.preview.show(asset);this.buttons();
  }
  applyPose(){this.preview?.update?.(this.state,Number(this.$('mount').value));}
  // Where a named part of the frame is. A frame whose parts stand outside its own element (a page's controls in
  // the studio's bar, its credits in the 출처) says where it keeps them.
  place(d,key){return d.querySelector(`[data-tt="${key}"]`);}
  // What a frame may decide about the view the model is drawn in.
  preferredAsset(){return null;}
  previewOptions(){return {};}
  previewStatus(status){
    // Once the map is drawn there is nothing to say (it draws imagery only, no buildings); the words are for what is not there.
    return ({ready:'',loading:'지도 불러오는 중',error:'3D 모델 표시 실패',imagery_error:'지도 영상 수신 오류',unavailable:'모델 없음'})[status]??status;
  }
  async close(){
    if(!this.dialog||this.busy)return;
    if(!await this.control('stop'))return; // Failed stop must remain visible, not claim OFF.
    this.teardown();
  }
  teardown(){
    if(!this.dialog)return;
    this.generation++;clearTimeout(this.timer);this.preview?.close();this.preview=null;
    globalThis.removeEventListener?.('pagehide',this.onPageHide);
    this.detach(this.dialog);this.dialog=null;this.state=null;this.operationId=null;this.history=null;this.historyRequestedAt=null;this.flowCount=null;this.flowSession=null;this.mapReady=false;
    this.failure=null;
  }
}
