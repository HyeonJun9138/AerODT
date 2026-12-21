// VehicleTwin's live monitoring (실시간 모니터링): the linked vehicle on the real map, with
// what it is sending shown as flight instruments on glass over it.
//
// There is nothing to operate here. The receiver is started and set up on the
// synchronisation settings page; this page only reads what it reports, ten times a second
// while it is on screen, and draws it. Every needle, tape and bar is a received figure:
// one that is not arriving is drawn as no reading, and nothing is animated for its own sake.
//
// The map fills the page (DESIGN.md "바깥과 안"). The map's view and where the link stands
// are in the studio's bar; the heading tape stays at the map's top centre; the instruments
// float over the map as panels (shell/scene_panels.js): 자세·속도 and 고도·상승률 at its
// sides and 추진·조종면·전원 along its foot, open at first, the streams heard a button away.
// They are flight displays: dark in either theme (vehicle_monitor.css).
import {arrivals,instruments,monitorLink,monitoredAsset,streamBars} from './vehicle_monitor_model.js';
import {SURFACE_NODES} from './link_test_parts.js';
import {ScenePanels} from '../../../../../platform/web/shell/scene_panels.js';
import {showCredits,hideCredits} from '../../../../../platform/web/shell/scene_credits.js';
import {iconSvg} from '../../../../../platform/web/shell/icons.js';

const STYLE=new URL('./vehicle_monitor.css',import.meta.url).href;
// The page's name for what it remembers (open panels) and for what it credits.
const PAGE='vehicle_monitor';
const POLL_MS=100;
const NS='http://www.w3.org/2000/svg';
const HEADING_PX=3,SPEED_PX=4,ALTITUDE_PX=1.4,PITCH_PX=3;
const ARC=150.8,RING=201.06; // three quarters, and the whole, of a circle of radius 32
const ROTOR_NAMES={FL:'전방 좌',FR:'전방 우',RL:'후방 좌',RR:'후방 우'};
const SURFACE_NAMES={aileron_l:'에일러론 좌',aileron_r:'에일러론 우',ruddervator_l:'러더베이터 좌',ruddervator_r:'러더베이터 우'};
const MAP_STATUS={loading:'지도 불러오는 중',ready:'',error:'지도 표시 실패',imagery_error:'지도 영상 수신 오류',unavailable:'모델 없음'};
// Where the link stands, as the tone of the bar's chip: the word says it, the dot repeats it.
const LINK_TONES={unknown:'idle',off:'idle',waiting:'caution',receiving:'ok',stale:'caution',error:'danger'};
// The link levels at which nothing is arriving: the map says so once, in its middle, in the same words whatever the
// cause; the cause is the bar's chip.
const QUIET={off:'수신 없음',waiting:'수신 없음',error:'수신 없음'};

// On a phone held upright the panels are one sheet along the foot of the map (shell/scene_panels.js sheet()): the
// map's place is marked while they are (data-sheet), with how much of it the sheet covers, from its foot up to the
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

function loadStyle(document){
  const head=document.head,present=head.querySelector('link[data-vehicle-monitor-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-vehicle-monitor-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}

// ---- the fixed parts of each instrument, drawn once
function headingScale(){
  let marks='';
  for(let degrees=-180;degrees<=540;degrees+=10){
    const x=degrees*HEADING_PX,major=degrees%30===0;
    marks+=`<path d="M${x} ${major?24:30}V38"/>`;
    if(!major)continue;
    const heading=((degrees%360)+360)%360;
    marks+=`<text x="${x}" y="17">${{0:'N',90:'E',180:'S',270:'W'}[heading]??String(heading).padStart(3,'0')}</text>`;
  }
  return marks;
}
function tapeScale(from,to,step,labelEvery,pixels,side){
  let marks='';
  for(let value=from;value<=to;value+=step){
    const y=-value*pixels,major=value%labelEvery===0;
    marks+=side==='left'?`<path d="M${major?44:52} ${y}H64"/>`:`<path d="M0 ${y}H${major?20:12}"/>`;
    if(major)marks+=`<text x="${side==='left'?38:26}" y="${y+4}" text-anchor="${side==='left'?'end':'start'}">${value}</text>`;
  }
  return marks;
}
function pitchLadder(){
  let marks='';
  for(const degrees of [-30,-20,-10,10,20,30]){
    const y=-degrees*PITCH_PX,half=Math.abs(degrees)%20===0?26:16;
    marks+=`<path d="M${-half} ${y}H${half}"/><text x="${half+6}" y="${y+3.5}">${Math.abs(degrees)}</text>`;
  }
  return marks;
}
function rollScale(){
  return [-60,-45,-30,-20,-10,0,10,20,30,45,60].map(degrees=>`<path transform="rotate(${degrees})" d="M0 -92V${degrees%30===0?-82:-86}"/>`).join('');
}
// The dial is drawn; its figure and unit are text over it, so they keep the type sizes whatever the dial's size.
const rotorGauge=id=>`<div class="vm-rotor" data-rotor="${id}"><div class="vm-rotor__dial"><svg viewBox="0 0 84 84" aria-hidden="true">
  <circle class="vm-rotor__track" cx="42" cy="42" r="32" stroke-dasharray="${ARC} ${RING}" transform="rotate(135 42 42)"/>
  <circle class="vm-rotor__value" cx="42" cy="42" r="32" stroke-dasharray="0 ${RING}" transform="rotate(135 42 42)" data-vm="rotor-arc-${id}"/></svg>
  <strong data-vm="rotor-rpm-${id}">—</strong><small>rpm</small></div>
  <span>${ROTOR_NAMES[id]}</span><small class="vm-rotor__note" data-vm="rotor-note-${id}"></small></div>`;
const tiltDial=id=>`<div class="vm-tilt"><svg viewBox="0 0 48 40" aria-hidden="true"><path class="vm-tilt__arc" d="M12 6A26 26 0 0 1 38 32"/>
  <g transform="translate(12 32)"><path class="vm-tilt__mast" d="M0 0V-26" data-vm="tilt-mast-${id}"/><circle r="2.5"/></g></svg>
  <span>틸트 ${id==='L'?'좌':'우'}</span><strong data-vm="tilt-${id}">—</strong></div>`;
const surfaceBar=id=>`<div class="vm-surface"><span>${SURFACE_NAMES[id]}</span>
  <svg viewBox="0 0 72 14" aria-hidden="true"><path class="vm-surface__track" d="M4 7H68M36 3V11"/><circle class="vm-surface__mark" cx="36" cy="7" r="4" data-vm="surface-mark-${id}"/></svg>
  <strong data-vm="surface-${id}">—</strong></div>`;

// Every part of the page. On build each is set where it stands: the map, its own tools, the heading tape and the quiet
// line in the page; the view and the link's chip in the studio's bar; the instruments in their panels; the credits in
// the 출처. The tapes are clipped to their windows, never scaled, so their marks keep their type size.
const FRAME=`
<div class="vm-body" data-vm="body">
  <div class="vm-map" data-vm="map"></div>
  <div class="vm-stage">
    <div class="vm-tools">
      <button type="button" class="adt-btn adt-btn--s adt-icon-btn" data-vm="recenter" aria-label="처음 시점으로" title="처음 시점으로">${iconSvg('locate',{size:16})}</button>
      <span class="vm-tools__state" data-vm="map-status" role="status"></span>
    </div>
    <div class="vm-heading" role="img" data-vm="heading-box" aria-label="기수 방위">
      <svg viewBox="0 0 360 42" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><g class="vm-scale" data-vm="heading-tape">${headingScale()}</g><path class="vm-pointer" d="M180 42l-6 -9h12z"/></svg>
      <strong data-vm="heading">—</strong>
    </div>
    <p class="vm-note" data-vm="note" role="status" hidden></p>
  </div>
</div>
<div class="adt-seg vm-views" role="group" aria-label="지도 시점" data-vm="views"><button type="button" data-view="follow" aria-pressed="true">추적</button><button type="button" data-view="top" aria-pressed="false">위에서</button><button type="button" data-view="free" aria-pressed="false">자유</button></div>
<span class="adt-chip vm-link" data-vm="link" data-tone="idle" role="status">확인 중</span>
<div class="vm-flight" data-vm="flight">
  <div class="vm-tape" data-vm="speed-box"><span>대기속도</span>
    <svg viewBox="0 0 64 220" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><g class="vm-scale" data-vm="speed-tape">${tapeScale(0,120,5,10,SPEED_PX,'left')}</g><path class="vm-pointer" d="M64 110l-9 -6v12z"/></svg>
    <strong data-vm="speed">—</strong><small>m/s</small></div>
  <div class="vm-attitude">
    <svg viewBox="-100 -100 200 200" role="img" data-vm="attitude-box" aria-label="자세">
      <defs><clipPath id="vm-horizon-clip"><circle r="80"/></clipPath></defs>
      <g clip-path="url(#vm-horizon-clip)"><g data-vm="horizon"><rect class="vm-sky" x="-300" y="-400" width="600" height="400"/><rect class="vm-earth" x="-300" y="0" width="600" height="400"/>
        <path class="vm-horizon-line" d="M-300 0H300"/><g class="vm-ladder">${pitchLadder()}</g></g></g>
      <circle class="vm-bezel" r="80"/><g class="vm-roll-scale">${rollScale()}</g>
      <path class="vm-roll-pointer" d="M0 -80l-5 9h10z" data-vm="roll-pointer"/>
      <path class="vm-aircraft" d="M-52 0h30l8 8M52 0h-30l-8 8"/><circle class="vm-aircraft-dot" r="2.5"/>
    </svg>
    <dl><dt>롤</dt><dd data-vm="roll">—</dd><dt>피치</dt><dd data-vm="pitch">—</dd><dt>지상속도</dt><dd data-vm="groundspeed">—</dd></dl>
  </div>
</div>
<div class="vm-height" data-vm="height-panel">
  <div class="vm-tape" data-vm="altitude-box"><span>고도</span>
    <svg viewBox="0 0 64 220" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><g class="vm-scale" data-vm="altitude-tape">${tapeScale(-100,3000,10,50,ALTITUDE_PX,'right')}</g><path class="vm-pointer" d="M0 110l9 -6v12z"/></svg>
    <strong data-vm="altitude">—</strong><small>m</small></div>
  <div class="vm-climb" data-vm="climb-box"><span>상승률</span>
    <svg viewBox="0 0 20 220" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><path class="vm-climb__track" d="M10 10V210M4 110H16"/><path class="vm-climb__value" d="M10 110V110" data-vm="climb-bar"/></svg>
    <strong data-vm="climb">—</strong><small>m/s</small></div>
  <dl class="vm-position"><dt>지면 위</dt><dd data-vm="height">—</dd><dt>위도</dt><dd data-vm="latitude">—</dd><dt>경도</dt><dd data-vm="longitude">—</dd><dt>위성</dt><dd data-vm="satellites">—</dd></dl>
</div>
<div class="vm-drive" data-vm="drive">
  <section class="vm-group" aria-label="추진"><h3>추진</h3><div class="vm-rotors">${['FL','FR','RL','RR'].map(rotorGauge).join('')}${['L','R'].map(tiltDial).join('')}</div></section>
  <section class="vm-group" aria-label="조종면"><h3>조종면</h3><div class="vm-surfaces">${Object.keys(SURFACE_NAMES).map(surfaceBar).join('')}</div></section>
  <section class="vm-group" aria-label="전원"><h3>전원</h3><div class="vm-battery"><strong data-vm="battery-percent">—</strong>
    <svg viewBox="0 0 120 12" preserveAspectRatio="none" aria-hidden="true"><rect class="vm-battery__track" width="120" height="12" rx="3"/><rect class="vm-battery__value" width="120" height="12" rx="3" data-vm="battery-bar"/></svg>
    <span data-vm="battery-detail">—</span></div></section>
</div>
<div class="vm-heard" data-vm="heard">
  <svg class="vm-activity" viewBox="0 0 96 18" preserveAspectRatio="none" data-vm="activity" role="img" aria-label="최근 수신량"></svg>
  <div class="vm-streams" data-vm="streams"></div>
</div>
<div data-vm="credit"></div>`;

const signed=(value,digits=1)=>value===null?'—':`${value>0?'+':''}${value.toFixed(digits)}`;
const plain=(value,digits=0)=>value===null?'—':value.toFixed(digits);
// An angle with its unit; no reading is a dash alone, not a dash in degrees.
const degrees=value=>value===null?'—':`${signed(value)}°`;

export class VehicleMonitorStudio{
  constructor({document=globalThis.document,window=document?.defaultView,host,fetch=(...args)=>globalThis.fetch(...args),style=loadStyle,
    loadMap=()=>import('/visualization/twinning_monitor_map.js'),
    setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}={}){
    Object.assign(this,{document,window,host,fetch,style,loadMap,setTimer,clearTimer});
    this.active=false;this.timer=null;this.generation=0;this.state=null;this.failed=false;this.history=[];
    this.assets=null;this.map=null;this.mapPending=false;this.shown=null;this.view='follow';this.layers={};this.mapState='';
    this.written=new Map();this.places=null;this.panels=null;this.frameNodes=[];this.creditBox=null;this.sizer=null;
    this.onVisible=()=>{if(this.active&&!this.document.hidden)this.schedule(0);};
  }
  // A named part, wherever it stands: in the page, in the studio's bar or in the 출처.
  part(key){return this.places?.get(key)??this.root?.querySelector(`[data-vm=${key}]`)??null;}
  async start(){
    await this.style(this.document);
    this.build();this.activate();
    return this;
  }
  // The map fills the page (DESIGN.md "바깥과 안"). The view stands beside the studio's title, the panels' buttons and
  // where the link stands at the bar's end. Without the studio (a test's bare host) they stand in a bar of the page's
  // own. The flight instruments are what the page is for: they are open at first; the streams heard a button away.
  build(){
    const d=this.document,frame=this.host.studioFrame??null,holder=d.createElement('div');
    holder.innerHTML=FRAME;
    this.places=new Map([...FRAME.matchAll(/data-vm="([\w-]+)"/g)].map(([,key])=>[key,holder.querySelector(`[data-vm=${key}]`)]));
    const take=key=>{const node=this.places.get(key);node.remove();return node;};
    this.root=d.createElement('div');this.root.className='vs-root vm-root';
    this.root.setAttribute('role','region');this.root.setAttribute('aria-label','실시간 모니터링');
    const body=take('body'),views=take('views'),link=take('link');
    // Cesium writes the map's credits here; the box itself is shown in the studio's 출처 (activate()).
    this.creditBox=take('credit');
    let toggles;
    if(frame){frame.scene();frame.views.append(views);toggles=frame.tools;this.root.append(body);}
    else{
      const bar=d.createElement('header'),spacer=d.createElement('span');bar.className='vm-bar';spacer.className='vm-bar__spacer';
      bar.append(views,spacer);this.root.append(bar,body);toggles=bar;
    }
    this.host.append(this.root);
    const P=this.panels=new ScenePanels({document:d,host:body,toggles,page:PAGE,sceneTools:true});
    // On a narrow map only one side panel stands (scene_panels.js): the one opened last. That is the attitude, so it is
    // added after the height; its button still comes first in the bar.
    const height=P.add({id:'height',title:'고도와 상승률',icon:'up',dock:'right',open:true,body:take('height-panel')});
    const flight=P.add({id:'flight',title:'자세와 속도',icon:'gauge',dock:'left',open:true,body:take('flight')});
    flight.toggle.remove();height.toggle.before(flight.toggle);
    const drive=P.add({id:'drive',title:'추진, 조종면, 전원',icon:'rotor',dock:'bottom',open:true,body:take('drive')});
    P.add({id:'heard',title:'수신 항목',icon:'list',dock:'right',open:false,body:take('heard')});
    const divider=d.createElement('span');divider.className='adt-bar-divider';divider.setAttribute('aria-hidden','true');
    toggles.append(divider,link);
    this.frameNodes=frame?[views,divider,link]:[];
    for(const button of views.querySelectorAll('button'))button.onclick=()=>this.look(button.dataset.view);
    this.part('recenter').onclick=()=>this.map?.recenter();
    // The side panels end above the drive panel, which runs along the whole foot of the map: how tall it is now.
    const Observer=this.window?.ResizeObserver;
    if(Observer){
      this.sizer=new Observer(()=>{const height=drive.panel.offsetHeight;if(height)body.style.setProperty('--vm-drive',`${height}px`);});
      this.sizer.observe(drive.panel);
    }
    // On a phone held upright the vehicle stands in the middle of what the sheet leaves of the map (--vm-sheet).
    this.sheetWatch=watchSheet(this.window,P,body,'--vm-sheet');
  }
  activate(){
    if(this.active||!this.root)return;
    this.active=true;this.document.addEventListener?.('visibilitychange',this.onVisible);
    // The map's credits go to the studio's 출처 (shell/scene_credits.js), not onto the map. Its ground is Cesium ion's.
    showCredits(this.document,PAGE,{nodes:[this.creditBox],ion:true});
    this.schedule(0);void this.openMap();
  }
  // Off screen it asks nothing and holds no map: the map's graphics memory goes back.
  deactivate(){
    this.active=false;this.generation++;
    if(this.timer!==null)this.clearTimer(this.timer);
    this.timer=null;this.document.removeEventListener?.('visibilitychange',this.onVisible);
    hideCredits(this.document,PAGE);
    this.map?.close();this.map=null;this.shown=null;this.layers={};this.mapState='';
  }
  destroy(){
    this.deactivate();this.sizer?.disconnect();this.sizer=null;this.sheetWatch?.disconnect();this.sheetWatch=null;this.panels?.destroy();this.panels=null;
    for(const node of this.frameNodes)node.remove?.();this.frameNodes=[];
    this.root?.remove();this.root=null;this.places=null;
  }
  schedule(ms){
    if(this.timer!==null)this.clearTimer(this.timer);
    this.timer=this.setTimer(()=>{this.timer=null;void this.poll();},ms);
  }
  async read(path){
    const response=await this.fetch(path,{cache:'no-store',signal:globalThis.AbortSignal?.timeout?.(4000)});
    if(!response.ok)throw new Error(String(response.status));
    return response.json();
  }
  async poll(){
    if(!this.active||this.document.hidden)return;
    const generation=this.generation;
    try{
      const state=await this.read('/api/twinning-test');
      if(generation!==this.generation)return;
      this.history=arrivals(this.history,this.state,state);
      this.state=state;this.failed=false;
      this.map?.update(state,0);
      if(this.map&&monitoredAsset(this.assets,state)?.asset_id!==this.shown)void this.showAsset();
    }catch{
      if(generation!==this.generation)return;
      this.failed=true;
    }
    this.paint();
    if(generation===this.generation&&this.active)this.schedule(POLL_MS);
  }

  // ---- the map
  async openMap(){
    if(this.map||this.mapPending)return;
    const C=this.window?.Cesium;
    if(!C){this.mapState='지도 엔진 없음';this.paintMap();return;}
    this.mapPending=true;const generation=this.generation;
    try{
      this.assets??=(await this.read('/api/visual-assets')).assets??[];
      const {TwinningMonitorMap}=await this.loadMap();
      if(generation!==this.generation||!this.active)return;
      this.map=new TwinningMonitorMap(C,this.part('map'),status=>{this.mapState=MAP_STATUS[status]??status;this.paintMap();},
        {creditContainer:this.creditBox??undefined,surfaceNodesOf:id=>SURFACE_NODES[id]??{},onLayer:(name,shown)=>{this.layers[name]=shown;this.paintMap();}});
      this.map.setView(this.view);
      await this.showAsset();
    }catch{this.mapState='지도 표시 실패';this.paintMap();}
    finally{this.mapPending=false;}
  }
  async showAsset(){
    const asset=monitoredAsset(this.assets,this.state);
    if(!this.map||!asset||asset.asset_id===this.shown)return;
    this.shown=asset.asset_id;
    await this.map.show(asset);
    if(this.state)this.map?.update(this.state,0);
  }
  look(view){
    this.view=view;
    for(const button of this.part('views').querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.dataset.view===view));
    this.map?.setView(view);this.map?.recenter();
  }
  paintMap(){
    if(!this.root)return;
    const missing=[this.layers.terrain===false?'지형 없음':null,this.layers.buildings===false?'건물 없음':null].filter(Boolean).join(', ');
    this.write('map-status','text',this.mapState||missing);
  }

  // ---- the instruments
  // One text, attribute or style of one element, written only when it has changed. What
  // moves is written as a style, so that it eases from one reading to the next instead of
  // stepping ten times a second.
  write(key,what,value){
    const id=`${key}|${what}`;
    if(this.written.get(id)===value)return;
    this.written.set(id,value);
    const node=this.part(key);if(!node)return;
    if(what==='text')node.textContent=value;
    else if(what.startsWith('style.'))node.style[what.slice(6)]=value;
    else node.setAttribute(what,value);
  }
  paint(){
    if(!this.root)return;
    const link=this.failed?{level:'error',label:'연결 실패',detail:'서버 응답 없음'}:monitorLink(this.state),i=instruments(this.state);
    this.root.dataset.link=link.level;
    // Where the link stands is said once, by the chip in the bar; what it means for the map, once, in its middle.
    this.write('link','text',link.label);this.write('link','title',link.detail);this.write('link','data-tone',LINK_TONES[link.level]??'idle');
    const note=this.part('note');if(note)note.hidden=!QUIET[link.level];
    this.write('note','text',QUIET[link.level]??'');this.write('note','title',link.detail);
    this.paintActivity();
    // Heading, speed and height: each scale slides under its fixed pointer.
    this.write('heading-box','data-live',String(i.heading!==null));
    this.write('heading-tape','style.transform',`translateX(${(180-(i.heading??0)*HEADING_PX).toFixed(1)}px)`);
    this.write('heading','text',i.heading===null?'—':`${String(Math.round(i.heading)%360).padStart(3,'0')}°`);
    this.write('speed-box','data-live',String(i.airspeed!==null));
    this.write('speed-tape','style.transform',`translateY(${(110+(i.airspeed??0)*SPEED_PX).toFixed(1)}px)`);
    this.write('speed','text',plain(i.airspeed,1));
    this.write('altitude-box','data-live',String(i.altitude!==null));
    this.write('altitude-tape','style.transform',`translateY(${(110+(i.altitude??0)*ALTITUDE_PX).toFixed(1)}px)`);
    this.write('altitude','text',plain(i.altitude,0));
    this.write('climb-box','data-live',String(i.climb!==null));
    this.write('climb-bar','d',`M10 110V${(110-(i.climbShare??0)*100).toFixed(1)}`);
    this.write('climb','text',signed(i.climb));
    // Attitude: the horizon turns against the roll and slides with the pitch.
    this.write('attitude-box','data-live',String(i.roll!==null));
    this.write('horizon','style.transform',`rotate(${(-(i.roll??0)).toFixed(2)}deg) translateY(${((i.pitch??0)*PITCH_PX).toFixed(1)}px)`);
    this.write('roll-pointer','style.transform',`rotate(${(-(i.roll??0)).toFixed(2)}deg)`);
    this.write('roll','text',degrees(i.roll));this.write('pitch','text',degrees(i.pitch));
    this.write('groundspeed','text',i.groundspeed===null?'—':`${i.groundspeed.toFixed(1)} m/s`);
    this.write('height','text',i.height===null?'—':`${i.height.toFixed(1)} m`);
    this.write('latitude','text',i.gps?`${i.gps.latitude.toFixed(5)}°`:'—');this.write('longitude','text',i.gps?`${i.gps.longitude.toFixed(5)}°`:'—');
    this.write('satellites','text',i.gps?.satellites===null||!i.gps?'—':String(i.gps.satellites));
    // Propulsion, surfaces and power.
    for(const rotor of i.rotors){
      this.write(`rotor-arc-${rotor.id}`,'style.strokeDasharray',`${((rotor.share??0)*ARC).toFixed(1)} ${RING}`);
      // An arc of no length still draws its round cap: with no reading there is no arc at all.
      this.write(`rotor-arc-${rotor.id}`,'data-live',String(rotor.rpm!==null));
      this.write(`rotor-rpm-${rotor.id}`,'text',rotor.rpm===null?'—':Math.round(rotor.rpm).toLocaleString('ko-KR'));
      this.write(`rotor-note-${rotor.id}`,'text',rotor.command===null?'':`출력 ${rotor.command.toFixed(0)} %`);
    }
    for(const side of ['L','R']){
      this.write(`tilt-mast-${side}`,'style.transform',`rotate(${(i.tilt[side]??0).toFixed(1)}deg)`);
      // A hinge that reports nothing is drawn as no reading, as the surfaces are, not as a hinge standing at 0°.
      this.write(`tilt-mast-${side}`,'data-live',String(i.tilt[side]!==null));
      this.write(`tilt-${side}`,'text',i.tilt[side]===null?'—':`${i.tilt[side].toFixed(0)}°`);
    }
    for(const surface of i.surfaces){
      this.write(`surface-mark-${surface.id}`,'style.transform',`translateX(${((surface.share??0)*30).toFixed(1)}px)`);
      this.write(`surface-mark-${surface.id}`,'data-live',String(surface.deg!==null));
      this.write(`surface-${surface.id}`,'text',degrees(surface.deg));
    }
    this.write('battery-bar','style.transform',`scaleX(${(Math.max(0,Math.min(100,i.battery.percent??0))/100).toFixed(3)})`);
    this.write('battery-percent','text',i.battery.percent===null?'—':`${i.battery.percent.toFixed(0)} %`);
    this.write('battery-detail','text',i.battery.volts===null?'—':`${i.battery.volts.toFixed(1)} V${i.battery.amps===null?'':`, ${i.battery.amps.toFixed(1)} A`}`);
    this.paintStreams();
  }
  // The last few seconds of arrivals as bars: it moves only when messages do.
  paintActivity(){
    const peak=Math.max(1,...this.history),key=this.history.join();
    if(key===this.activityKey)return;
    this.activityKey=key;
    const box=this.part('activity'),bars=this.history.map((count,index)=>{
      const bar=this.document.createElementNS(NS,'rect'),height=count?Math.max(2,count/peak*16):1;
      bar.setAttribute('x',String(index*3));bar.setAttribute('y',String(17-height));bar.setAttribute('width','2');bar.setAttribute('height',String(height));
      return bar;
    });
    box.replaceChildren(...bars);
  }
  paintStreams(){
    const rows=streamBars(this.state),key=rows.map(row=>`${row.name}:${row.status}:${row.share.toFixed(2)}`).join();
    if(key===this.streamsKey)return;
    this.streamsKey=key;
    // How many of the streams are arriving is the panel's figure, beside its name; with none heard, one line says so.
    this.panels?.setMeta('heard',rows.length?`${rows.filter(row=>row.status==='receiving').length} / ${rows.length}`:'');
    if(!rows.length){
      const empty=this.document.createElement('p');empty.className='adt-empty vm-empty';empty.textContent='수신 없음';
      this.part('streams').replaceChildren(empty);return;
    }
    this.part('streams').replaceChildren(...rows.map(row=>{
      const line=this.document.createElement('div');line.className='vm-stream';line.dataset.status=row.status;
      const name=this.document.createElement('span');name.textContent=row.name;
      const bar=this.document.createElement('i');bar.style.setProperty('--share',String(row.share));
      const rate=this.document.createElement('small');rate.textContent=row.hz===null?'—':`${row.hz.toFixed(row.hz<10?1:0)} Hz`;
      line.append(name,bar,rate);return line;
    }));
  }
}
