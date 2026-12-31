import {flightProgress,groundSpeed,navClock,navDuration} from './cockpit_flight_progress.js';
import {routeGuidance,angleDelta} from './cockpit_route.js';
import {verticalProfile,verticalGuidance,recordedProfile,recordedGuidance,heightCue,heightAlert,belowDecision} from './cockpit_vertical.js';
import {heightWords} from './cockpit_height_marks.js';
import {fitGroundRangeKm,GROUND_RANGES_KM,surfaceOrigin,surfaceDistance} from './cockpit_surface.js';
import {buildFlightDisplay,buildNavigationDisplay,buildCameraDisplay,paintAttitude,paintInstruments,paintScales,PFD} from './cockpit_instruments.js';
import {formatSpeed,formatAltitude,formatVertical,localVelocity,unitSet,batteryLevel} from '../../../../../platform/web/flight_instruments.js';
import {CockpitPropulsion} from './cockpit_propulsion.js';
import {buildElement, updateReadout as write, updateAttribute as attr, updateField} from '../../../../../platform/web/dom_builder.js';
import {iconLabel} from '../../../../../platform/web/shell/icons.js';
import {paintCockpitMarks} from './cockpit_marks.js';
const {glassAction}=await import(import.meta.url.startsWith('file:')
  ? '../../../../../visualization/web/cockpit_keys.js' : '/visualization/cockpit_keys.js');
const {flownPath,spotsOn}=await import(import.meta.url.startsWith('file:')
  ? '../../../../../visualization/web/route_geometry.js' : '/visualization/route_geometry.js');
const finite = value => typeof value === 'number' && Number.isFinite(value);
const fmt = (value, digits = 0) => finite(value) ? value.toFixed(digits).replace(/^-(0\.?0*)$/, '$1') : '—';
const degrees = Math.PI / 180;
const stop = event => event.stopPropagation?.();
// The unit set the pilot last chose stays with the browser, not with a flight.
const UNITS_KEY = 'aerodt.cockpit.units';
const savedUnits = document => {try {return document.defaultView?.localStorage?.getItem(UNITS_KEY) === 'si' ? 'si' : 'aviation';} catch {return 'aviation';}};
// The end of the rotor bar where the aircraft's own full rotor speed is not known.
const ROTOR_FULL_RPM = 1600;
// The flight room names the flight regime by a code; the display has the words the map uses.
const PHASES={hover:'호버',transition_to_cruise:'순항 전환',cruise:'순항',transition_to_hover:'수직 비행 전환'};
// Below this airspeed (m/s) the angle the air comes from says nothing about the turn.
const SLIP_MIN_MPS=8;

// A read-only presentation of the caller's displayed snapshot. No timers,
// requests, flight commands or second renderer; anchors belong to the scene.
export class CockpitPanel {
  constructor({document, onCameraChange = () => {}, onPlayback = () => {}, onViewpoint = () => {}, onPreviewSeat, onOccupants = () => {}, onScreenFocus = () => {}}) {
    this.onScreenFocus=onScreenFocus;this.document = document;this.onCameraChange=onCameraChange;this.onViewpoint=onViewpoint;this.onOccupants=onOccupants;
    this.onPreviewSeat=onPreviewSeat;
    this.active = false;
    this.lastPaint = -Infinity;
    this.rangeKm = 1;
    // Which deck and assignment the ground range was last fitted to, and
    // whether the pilot has since chosen a range by hand. Both are what keeps
    // the fit from arguing with the range button while an aircraft taxis.
    this.groundFitKey = null;
    this.rangeUserSet = false;
    this.headingUp = true;
    this.readouts = {};
    this.root = buildElement(document, 'div', {class:'cockpit-instruments', 'aria-label':'실시간 조종석 계기'});
    this.root.style.setProperty('--cockpit-brightness', '1');
    this.toolbar = buildElement(document, 'section', {class:'cockpit-toolbar', 'aria-label':'시뮬레이션 설정'});
    this.dockBody=buildElement(document,'div',{class:'cockpit-dock-body',id:'cockpit-dock-body'});
    const group=(label,...children)=>buildElement(document,'div',{class:'cockpit-dock-group'},buildElement(document,'span',{class:'cockpit-dock-label',text:label}),buildElement(document,'div',{class:'cockpit-dock-actions'},...children));
    this.playbackTime=buildElement(document,'strong',{class:'cockpit-playback-time',text:'—'});
    this.playbackToggle=this.button('재생','playback-toggle',()=>onPlayback('toggle'));
    this.playbackRate=this.button('×1','playback-rate',()=>onPlayback('rate'));
    this.playbackGroup=group('재생',this.playbackTime,this.playbackToggle,this.playbackRate);this.playbackGroup.hidden=true;
    this.viewControls=group('객실 시점');this.cabinControls=this.viewControls;
    this.displayControls=group('객실 표시');
    // A panel that covers the view needs a way out that is not the handle it
    // was opened from -- reaching back down to the same button to dismiss it
    // is the one thing nobody tries.
    this.dockClose=iconLabel(this.document,this.button('','dock-close',()=>this.setDockExpanded(false)),'close');
    this.dockClose.className='cockpit-dock-close';
    this.dockClose.setAttribute('aria-label','조작 패널 닫기');
    this.dockClose.setAttribute('title','닫기');
    this.dockTitle=buildElement(document,'b',{text:'재생 설정'});
    this.dockBody.append(buildElement(document,'div',{class:'cockpit-dock-head'},this.dockTitle,this.dockClose));
    this.dockHint=buildElement(document,'p',{class:'cockpit-dock-label',text:'기체 준비 중, 조종석 진입 또는 수동 배정 후 조작 가능'});
    this.standaloneViews=buildElement(document,'div',{class:'cockpit-dock-actions'});
    this.standaloneViews.hidden=true;
    this.dockBody.append(this.playbackGroup,this.standaloneViews,this.dockHint);
    this.dockToggle=this.button('조작','dock-toggle',()=>this.setDockExpanded(!this.dockExpanded));
    this.dockToggle.className='cockpit-dock-handle';this.dockToggle.setAttribute('aria-controls','cockpit-dock-body');
    this.toolbar.append(this.dockBody,this.dockToggle);
    this.setDockExpanded(false);
    this.screens = {};this.focusButtons={};
    for (const [id, title] of [['pfd','PRIMARY FLIGHT'], ['nav','NAVIGATION'], ['system','AIRCRAFT SYSTEMS']]) {
      const screen = buildElement(document, 'section', {class:`cockpit-screen cockpit-${id}`, 'data-screen':id, 'aria-label':title});
      const titleNode = buildElement(document, 'header', {class:'cockpit-screen-title'}, buildElement(document,'span',{text:id==='system'?'VISION':id.toUpperCase()}),buildElement(document,'small',{text:title}));
      const focus=this.button(`${id==='system'?'VISION':id.toUpperCase()} 확대`,`focus-${id}`,()=>this.setScreenFocus(this.focusScreen===id?null:id));
      focus.setAttribute('aria-label',`${title} 확대 또는 원위치`);focus.setAttribute('aria-pressed','false');
      let level=0;const brightness=this.button('밝기',`brightness-${id}`,()=>{level=(level+1)%3;screen.style.setProperty('--cockpit-brightness',String([1,.75,.5][level]));});
      brightness.setAttribute('aria-label',`${title} 밝기`);
      focus.textContent='확대';this.focusButtons[id]=focus;
      titleNode.append(buildElement(document,'div',{class:'cockpit-mfd-tools'},brightness,focus));screen.append(titleNode);
      this.screens[id] = screen;
      this.root.append(screen);
    }
    this.units = savedUnits(document);
    this.buildPfd(); this.buildNav(); this.buildSystem();
    this.unitsButton = this.button('', 'units', () => this.setUnits(this.units === 'si' ? 'aviation' : 'si'));
    this.screens.pfd.querySelector('.cockpit-mfd-tools').append(this.unitsButton);
    this.setUnits(this.units, false);
    // The pointer stays with the panel; a key pressed on one of its buttons goes on to the views and the pause of the flight.
    for (const node of [this.root,this.toolbar,this.viewControls,this.displayControls,...Object.values(this.screens)]) {
      node.onpointerdown=stop; node.onclick=stop; node.ondblclick=stop;
      node.onwheel=event=>{stop(event);event.preventDefault?.();};
    }
    // Use the glass as a large touch target. Its own controls keep their actions.
    for (const [id,screen] of Object.entries(this.screens)) {
      screen.onclick=event=>{
        stop(event);
        if (!this.active || screen.hidden || event.target?.closest?.('button,input,select,a,[role="slider"]')) return;
        // A tap on the glass works the instrument that is on it, as in every cockpit
        // of this panel. Only the display's own 확대 button enlarges it.
        const next=glassAction(id,{cameraOn:Boolean(this.cameraEnabled),page:this.propulsion?.enabled?this.propulsion.page:'batt',tilt:this.propulsion?.tilts!==false});
        if(next)this.panelAction(next);
      };
    }
    this.close();
  }
  // What a panel switch, or a tap on a display's glass, does on the displays. It never
  // enlarges a display and never opens a window outside the panel.
  panelAction(id){
    if(!this.active)return;
    if(id==='units')this.unitsButton.click();
    else if(id==='hdg')this.orientationButton?.click();
    else if(id==='cam')this.setCameraEnabled(!this.cameraEnabled);
    else if(id==='epu'||id==='batt'||id==='tilt'){
      if(this.propulsion?.enabled)this.propulsion.select(id);
      else if(this.cameraEnabled)this.setCameraEnabled(false);
    }
  }
  button(text, action, handler) {
    return buildElement(this.document,'button',{type:'button',text,'data-action':action,onclick:event=>{stop(event);handler();}});
  }
  // Aviation units (knots, feet, feet per minute) or SI (m/s, m): the tapes and their readouts follow.
  setUnits(units, remember = true) {
    this.units = units === 'si' ? 'si' : 'aviation';
    const si = this.units === 'si';
    this.unitsButton.textContent = si ? 'M/S, M' : 'KT, FT';
    this.unitsButton.setAttribute('aria-pressed', String(si));
    this.unitsButton.setAttribute('aria-label', si ? '단위: SI (m/s, m). 항공 단위로 바꾸기' : '단위: 항공 (kt, ft). SI로 바꾸기');
    paintScales(this);
    this.lastPaint = -Infinity;
    if (remember) try {this.document.defaultView?.localStorage?.setItem(UNITS_KEY, this.units);} catch {}
  }
  setDockExpanded(expanded){
    if(expanded){
      this.onDockOpen?.();
      this.refreshDockVisibility();
    }
    this.dockExpanded=Boolean(expanded);this.toolbar.setAttribute('data-expanded',String(this.dockExpanded));
    this.dockBody.inert=!this.dockExpanded;this.dockBody.setAttribute('aria-hidden',String(!this.dockExpanded));
    this.dockToggle.setAttribute('aria-expanded',String(this.dockExpanded));
    this.dockToggle.textContent='조작';
    this.dockToggle.setAttribute('aria-label',this.dockExpanded?'조작 패널 닫기':'조작 패널 열기');
  }
  setCabin(profile,assetId){
    const rotorList=Boolean(profile?.cockpit_module?.transplant)||assetId==='volocity';
    if(rotorList||profile?.cockpit_module?.version?.startsWith('kp2a_'))this.propulsion??=new CockpitPropulsion(this);
    this.propulsion?.mount(profile,assetId);
    this.cabinProfile=profile;this.seatIndex=-1;this.occupantsShown=false;
    this.rearButton=this.button('객실 보기','view-cabin',()=>this.onViewpoint('cabin'));
    this.pilotButton=this.button('조종석 정면','view-pilot',()=>this.onViewpoint('pilot'));
    this.seatButton=this.button('승객석 앉기','view-seat',()=>{const seats=profile.viewpoints??[];if(!seats.length)return;this.seatIndex=(this.seatIndex+1)%seats.length;this.onViewpoint(seats[this.seatIndex].id);});
    this.seatButton.disabled=!profile.viewpoints?.length;
    if(this.onPreviewSeat){
      for(const [button,seat] of [[this.pilotButton,()=>'pilot'],[this.rearButton,()=>'cabin'],
        [this.seatButton,()=>profile.viewpoints?.[(this.seatIndex+1)%profile.viewpoints.length]?.id]]){
        button.onpointerenter=button.onfocus=()=>{if(!button.disabled)this.onPreviewSeat(seat());};
        button.onpointerleave=button.onblur=()=>this.onPreviewSeat(null);
      }
    }
    this.occupantsButton=this.button('착석 미리보기','occupants',()=>{this.occupantsShown=!this.occupantsShown;this.occupantsButton.setAttribute('aria-pressed',String(this.occupantsShown));this.onOccupants(this.occupantsShown);});
    this.occupantsButton.disabled=!profile.occupant_nodes?.length;this.occupantsButton.setAttribute('aria-pressed','false');
    this.occupantsButton.setAttribute('title','객실 배치용 인물 표현, 실제 탑승 인원과 무관');
    this.overheadButton=profile.cockpit_module?.version?.startsWith('kp2a_')&&!profile.cockpit_module.transplant?
      this.button('천장 패널','view-overhead',()=>{this.setDockExpanded(false);this.onViewpoint('overhead');}):null;
    this.standaloneViews.replaceChildren();
    if(this.overheadButton){
      if(this.onPreviewSeat){
        this.overheadButton.onpointerenter=this.overheadButton.onfocus=()=>this.onPreviewSeat('overhead');
        this.overheadButton.onpointerleave=this.overheadButton.onblur=()=>this.onPreviewSeat(null);
      }
      for(const [title,view] of [['조종석 정면','pilot'],['천장 패널','overhead']]){
        this.standaloneViews.append(this.button(title,'view-'+view,()=>{
          this.setDockExpanded(false);this.onViewpoint(view);
        }));
      }
    }
    this.refreshDockVisibility();
    const views=[this.pilotButton,this.rearButton,this.seatButton];
    if(this.overheadButton)views.push(this.overheadButton);
    this.cabinControls.querySelector('.cockpit-dock-actions').replaceChildren(...views);
    this.displayControls.querySelector('.cockpit-dock-actions').replaceChildren(this.occupantsButton);
    this.setViewpointLabel('pilot');
  }
  setViewpointLabel(id){
    const label=id==='overhead'?'천장 패널':id==='cabin'?'객실 뒤쪽':id==='pilot'?'조종석':this.cabinProfile?.viewpoints?.find(v=>v.id===id)?.label??id;
    if(this.seatButton)this.seatButton.textContent=id.startsWith('seat_')?`${label}, 다음 좌석`:'승객석 앉기';
    this.viewControls.setAttribute('aria-label',`객실 시점: ${label}`);
    for(const button of [this.rearButton,this.pilotButton,this.overheadButton,this.seatButton,...this.standaloneViews.children]){
      if(!button)continue;
      const pressed=button===this.seatButton?id.startsWith('seat_'):button.getAttribute('data-action')==='view-'+id;
      button.setAttribute('aria-pressed',String(pressed));
    }
  }
  setPlayback({enabled=false,time='—',playing=false,speed='×1',canToggle=false,canRate=false,manualFleet=false}={}){
    // Keep translated labels and avoid rebuilding the SVG on every clock tick.
    if(this.manualFleetPlayback!==manualFleet){
      this.manualFleetPlayback=manualFleet;
      this.playbackGroup.querySelector('.cockpit-dock-label').textContent=manualFleet?'시뮬레이션 (전체 운항)':'시뮬레이션 재생';
    }
    this.playbackEnabled=enabled;
    const hidden=!enabled||Boolean(this.manualMode&&!manualFleet);
    if(this.playbackGroup.hidden!==hidden)this.playbackGroup.hidden=hidden;
    write(this.playbackTime,time);
    if(this.playbackPlaying!==playing){
      this.playbackPlaying=playing;
      iconLabel(this.document,this.playbackToggle,playing?'pause':'start',playing?'시뮬레이션 일시정지':'시뮬레이션 재생');
    }
    if(this.playbackToggle.disabled!==!canToggle)this.playbackToggle.disabled=!canToggle;
    if(this.playbackRate.textContent!==speed)this.playbackRate.textContent=speed;
    if(this.playbackRate.disabled!==!canRate)this.playbackRate.disabled=!canRate;
    this.refreshDockVisibility();
  }
  metric(key,label,unit='') {
    const value=buildElement(this.document,'strong',{'data-readout':key,text:'—'});
    this.readouts[key]=value;
    return buildElement(this.document,'div',{class:`cockpit-metric cockpit-metric-${key}`},buildElement(this.document,'span',{class:'cockpit-metric-label',text:label}),value,buildElement(this.document,'small',{text:unit}));
  }
  applyRangeKm(km){
    if(!finite(km)||km<=0||km===this.rangeKm)return false;
    this.rangeKm=km;
    this.rangeButton.textContent=this.groundMode?`${Math.round(km*1000)} m`:`${km} km`;
    return true;
  }
  // Fit the ground range to the deck the aircraft is on and the stand and pad
  // it is taxiing between. Fitted when that changes, and after that widened the
  // moment the chart outgrows the range but closed in only when the fit has
  // fallen two steps: one step of drift is how a range flickers back and forth
  // while an aircraft taxis. A range the pilot chose holds until the next leg.
  fitGroundRange(chart,position){
    if(!chart){this.groundFitKey=null;return;}
    const fitted=fitGroundRangeKm(chart,position,GROUND_RANGES_KM);
    if(!finite(fitted))return;
    const key=`${chart.id??chart.name??''}|${chart.gate??''}|${chart.fato??''}`;
    if(key!==this.groundFitKey){
      this.groundFitKey=key;this.rangeUserSet=false;this.applyRangeKm(fitted);return;
    }
    if(this.rangeUserSet)return;
    const here=GROUND_RANGES_KM.indexOf(this.rangeKm),want=GROUND_RANGES_KM.indexOf(fitted);
    if(fitted>this.rangeKm||(here>=0&&want>=0&&here-want>=2))this.applyRangeKm(fitted);
  }
  buildPfd(){buildFlightDisplay(this);}
  // Read-only command monitor. Never infer stick input from aircraft attitude.
  setControlInputs(controls=null){
    const c=controls?.source==='observation'?null:controls;
    const ap=c?.autopilot?.enabled===true;
    const source=!c?'NO INPUT':ap?'AP THR':c.enabled===false?'HELD':({joystick:'JOYSTICK',keyboard:'KEYBOARD',screen:'SCREEN'})[c.source]??'MANUAL';
    const hold=c?.hold?.engaged?c.hold.mode:null;
    const mode=ap?'AP NAV':hold==='position'?'HOVER':hold==='altitude'?'ALT HOLD':'COMMAND';
    write(this.inputMode,mode);attr(this.inputMode,'data-guided',String(mode!=='COMMAND'));
    write(this.inputSource,source);
    for(const key of ['throttle','roll','pitch','yaw']){
      const raw=ap&&key!=='throttle'?null:c?.[key];
      const value=finite(raw)?Math.max(key==='throttle'?0:-1,Math.min(1,raw)):null;
      const text=value===null?'—':`${value>0&&key!=='throttle'?'+':''}${Math.round(value*100)}`;
      write(this.readouts[`input_${key}`],text);
      const fill=this.inputBars[key],hidden=value===null;
      if(fill.hidden!==hidden)fill.hidden=hidden;
      const left=key==='throttle'?'0%':`${50+Math.min(0,value??0)*50}%`,width=`${Math.abs(value??0)*(key==='throttle'?100:50)}%`;
      if(fill.style.left!==left)fill.style.left=left;
      if(fill.style.width!==width)fill.style.width=width;
    }
  }
  buildNav(){buildNavigationDisplay(this);}
  buildSystem(){buildCameraDisplay(this);}
  setCameraEnabled(enabled){
    this.cameraEnabled=Boolean(enabled);this.cameraReady=false;this.cameraCover.hidden=this.cameraEnabled;
    this.cameraAge.textContent=this.cameraEnabled?'LOADING':'STANDBY';
    iconLabel(this.document,this.cameraOff,'power',this.cameraEnabled?'ON':'OFF');this.cameraOff.setAttribute('aria-pressed',String(this.cameraEnabled));
    this.cameraLabel.textContent=({front:'CAM 01 / FORWARD',left:'CAM 02 / LEFT',right:'CAM 03 / RIGHT',down:'CAM 04 / DOWN',around:'SURROUND / TOP VIEW'})[this.cameraMode];
    for(const [id,b] of Object.entries(this.cameraButtons))b.setAttribute('aria-pressed',String(id===this.cameraMode));
    this.cameraAge.removeAttribute?.('data-missing');this.cameraAge.title='';
    this.propulsion?.sync();
    this.hardware?.refresh();
    this.onCameraChange({enabled:this.cameraEnabled,mode:this.cameraMode});
  }
  setCameraStatus({text,age,label}={}){
    if(this.propulsion?.enabled&&!this.cameraEnabled)return;
    if(text!==undefined)this.cameraAge.title=text;
    if(age!==undefined){this.cameraAge.textContent=age;this.cameraReady=age==='● 3D LIVE'||age==='HELD POSE';}
    if(label!==undefined)this.cameraLabel.textContent=label;
  }
  setDockAvailable(available){this.dockAvailable=Boolean(available);this.refreshDockVisibility();}
  refreshDockVisibility(){
    const hidden=!this.active&&!this.manualMode&&!this.dockAvailable;
    if(this.toolbar.hidden!==hidden)this.toolbar.hidden=hidden;
    // Single-flight replay can be opened without the selection strip. In
    // that case there is no Camera menu to hold the two pilot look shortcuts.
    const solo=this.active&&this.overheadButton&&
      (!this.viewControls.isConnected||this.document.getElementById?.('aircraft-dashboard')?.hidden);
    if(this.standaloneViews.hidden!==!solo)this.standaloneViews.hidden=!solo;
    const hideHint=Boolean(this.manualMode||this.playbackEnabled||this.active);
    if(this.dockHint&&this.dockHint.hidden!==hideHint)this.dockHint.hidden=hideHint;
    const title=this.manualMode?'수동 조종':solo?'조종석':'재생 설정';
    if(this.dockTitleKey!==title){
      this.dockTitleKey=title;
      this.dockTitle.textContent=title;this.toolbar.setAttribute('aria-label',title);
    }
  }
  setManualMode(manual){
    const next=Boolean(manual);
    if(this.manualMode!==next){
      this.manualMode=next;
      this.playbackGroup.hidden=(next&&!this.manualFleetPlayback)||!this.playbackEnabled;
    }
    this.refreshDockVisibility();
  }
  open() { if(this.destroyed)return;this.active=true;this.root.hidden=false;this.toolbar.hidden=false;this.viewControls.hidden=this.displayControls.hidden=false;this.setDockExpanded(false);this.lastPaint=-Infinity; }
  // `between`: a frame between two full repaints, which only moves what is there. Which numbers of the ladder and of the
  // standby horizon are shown changes the drawing itself, so that waits for the repaint, a tenth of a second at most.
  paintHorizon(pitch,roll,between=false) {
    this.hardware?.attitude(pitch,roll,between);
    const missing=!finite(pitch)||!finite(roll);updateField(this.attitude,'hidden',missing);
    attr(this.horizonMissing,'visibility',missing?'visible':'hidden');
    const pose=missing?'':`rotate(${-roll} ${PFD.cx} ${PFD.cy}) translate(0 ${pitch*PFD.k})`;
    for(const node of [this.attitude,this.ladder]){attr(node,'visibility',missing?'hidden':'visible');if(!missing)attr(node,'transform',pose);}
    // Numbers well outside the window are taken out, so the browser does not lay them out again on every frame of a turn.
    if(!missing&&!between)for(const [angle,pair] of this.ladder._numbers)attr(pair,'display',Math.abs(angle-pitch)>25?'none':'inline');
  }
  // Between full repaints the aircraft goes on turning and tilting. The whole display is repainted
  // ten times a second (the NAV picture rebuilds its chart, and numbers read better held), which on
  // a 31 a second display came out at 7.6: the horizon stepped while the view outside it flowed.
  // This moves only the horizon, the bank pointer, the heading rose and what rides on it, to this
  // frame's pose: a dozen attributes. What kind of attitude it is, the course and the track are the
  // last full repaint's, so the two never disagree about what is shown, only about how fresh it is.
  paintMotion(identity,pose={}) {
    const kept=this.motionFrame;
    if(!this.active||this.destroyed||!kept||identity!==this.identity)return false;
    const heading=kept.headingKnown&&finite(pose.heading_deg)?((pose.heading_deg%360)+360)%360:null;
    const pitch=kept.attitude&&finite(pose.pitch_deg)?pose.pitch_deg:null,roll=kept.attitude&&finite(pose.roll_deg)?pose.roll_deg:null;
    this.paintHorizon(pitch,roll,true);
    paintAttitude(this,{heading,pitch,roll,velocity:kept.velocity,cue:kept.cue,guided:kept.steered&&finite(heading)});
    return true;
  }
  update(state={},now=0) {
    if(!this.active||this.destroyed)return false;
    const e=state.entity||{},t=state.telemetry||{},m=state.mission||{};
    const identity=e.entity_id??null;
    const stale=Boolean(state.stale||e.stale||e.quality==='stale');
    if(identity===this.identity&&state.epoch===this.epoch&&stale===this.lastStale&&now>=this.lastPaint&&now-this.lastPaint<100)return false;
    this.lastStale=stale;
    this.propulsion?.update(state);
    const craft=this.propulsion?.craft??null;
    this.identity=identity;this.epoch=state.epoch;this.lastPaint=now;
    const attitude=e.orientation_source==='attitude';
    const heading=(attitude||e.orientation_source==='ground_track')&&finite(e.heading_deg)?((e.heading_deg%360)+360)%360:null;
    const pitch=attitude&&finite(e.pitch_deg)?e.pitch_deg:null,roll=attitude&&finite(e.roll_deg)?e.roll_deg:null;
    const velocity=Array.isArray(e.velocity_ecef_mps)&&e.velocity_ecef_mps.length===3&&e.velocity_ecef_mps.every(finite)?e.velocity_ecef_mps:null;
    const speed=finite(e.recorded_speed_mps)?e.recorded_speed_mps:finite(e.ground_speed_mps)?e.ground_speed_mps:velocity?Math.hypot(...velocity):null;
    let vertical=finite(e.vertical_speed_mps)?e.vertical_speed_mps:null;
    if(!finite(vertical)&&e.velocity_reference!=='latest_observation'&&velocity&&finite(e.latitude_deg)&&finite(e.longitude_deg)) {
      const lat=e.latitude_deg*degrees,lon=e.longitude_deg*degrees;
      vertical=velocity[0]*Math.cos(lat)*Math.cos(lon)+velocity[1]*Math.cos(lat)*Math.sin(lon)+velocity[2]*Math.sin(lat);
    }
    const values={heading:finite(heading)?`${String(Math.round(heading)%360).padStart(3,'0')}°`:'—',pitch:fmt(pitch,1),roll:fmt(roll,1),speed:formatSpeed(speed,this.units),altitude:formatAltitude(e.altitude_m,this.units),vertical:formatVertical(vertical,this.units),
      battery:fmt(t.battery_soc_pct),rpm:fmt(finite(t.rotor_rpm)?t.rotor_rpm:finite(t.rotor_radps)?t.rotor_radps*60/(2*Math.PI):null),tilt:fmt(t.tilt_deg,1),mode:t.mode||'미수신'};
    // Time and destination belong to the active navigation mode.
    for(const [key,value] of Object.entries(values)){
      write(this.readouts[key],typeof value==='string'?value:'미수신');
    }
    updateField(this.modeCell,'hidden',!t.mode);
    // PHASE is a status annunciator, not the turnaround instruction line.
    // Keep the complete received text available without crowding MODE/TIME.
    const received=t.flight_phase||m.phase||'미수신',phase=String(PHASES[received]??received),shortPhase=phase.split(/\s*[·•]\s*|, /)[0].trim()||phase;
    write(this.readouts.phase,shortPhase);
    attr(this.readouts.phase,'title',phase);
    attr(this.readouts.phase,'aria-label',`운항 상태: ${phase}`);
    const airspeed=finite(e.airspeed_mps)&&e.airspeed_mps===speed;
    write(this.speedLabel,airspeed?'SPD TAS':finite(e.recorded_speed_mps)?'SPD REC':finite(e.ground_speed_mps)?'SPD GS':'SPD ECEF');
    attr(this.speedLabel,'title',airspeed?'True airspeed':`Not airspeed${state.speedNote?`, ${state.speedNote}`:''}`);
    write(this.systemNote,state.systemNote||'AIRCRAFT SYSTEMS');
    attr(this.screens.pfd.querySelector('.cockpit-system-grid'),'title',this.systemNote.textContent);
    write(this.altLabel,e.altitude_reference==='MSL'?'ALT MSL':e.altitude_reference==='ellipsoid'?'ALT ELLIPS':e.altitude_reference==='field'?'ALT QFE':'ALT REF ?');
    attr(this.altLabel,'title',e.altitude_reference==='field'?'Height above the takeoff point':'Not AGL; ALT REF ? means altitude datum unavailable');
    this.hardware?.paint(state);
    write(this.headingLabel,attitude?'HDG':'TRK');
    this.paintHorizon(pitch,roll);
    write(this.status,stale?'오래된 상태':identity?'수신 중':'미수신');
    attr(this.status,'data-stale',String(Boolean(stale)));
    // Where the plan says to go, and where the aircraft is in fact going (track and flight path).
    this.routeCue=routeGuidance(e,m);
    const local=e.velocity_reference==='latest_observation'?null:localVelocity(velocity,e.latitude_deg,e.longitude_deg);
    const motion={track:finite(e.track_deg)?e.track_deg:local?.track??null,flightPath:finite(e.flight_path_deg)?e.flight_path_deg:local?.flightPath??null};
    const guided=Boolean(this.routeCue&&!stale&&!m.holding&&finite(heading));
    // What this repaint decided, for the frames until the next one (paintMotion).
    this.motionFrame={attitude,headingKnown:attitude||e.orientation_source==='ground_track',velocity:motion,cue:this.routeCue,steered:Boolean(this.routeCue&&!stale&&!m.holding)};
    const height=this.heightGuide(e,m,t,{stale,vertical,identity,epoch:state.epoch,time_s:state.stateTime,wing:craft?Boolean(craft.schedule):true});
    paintInstruments(this,{speed,altitude:e.altitude_m,height,heading,pitch,roll,vertical,mission:m,entity:e,stateTime:state.stateTime??e.state_time,velocity:motion,cue:this.routeCue,guided,
      speedRate:stale?null:this.speedTrend(identity,state.epoch,speed,state.stateTime??e.state_time??now/1000),
      selected:stale?null:this.selectedValues(e,height.guide),slip:finite(e.sideslip_deg)&&e.airspeed_mps>SLIP_MIN_MPS?e.sideslip_deg:null,
      corridor:craft?.schedule&&finite(t.tilt_deg)?{...craft.schedule,airspeed}:null});
    this.paintSystemBars(t);
    write(this.fma.children[0],stale?'STALE':'OBSERVED');attr(this.fma,'data-stale',stale);
    this.paintAlert(t.battery_soc_pct);
    if(identity&&!stale)this.hearBattery(identity,t.battery_soc_pct);
    this.paintNav(e,m,state.nearby,heading,state.nearbyNote,Boolean(stale));
    // Without a side the track is the path itself: the narrower column of this display says no more.
    write(this.pfdGuidance,this.guidanceText.textContent.replace(' ON PATH',''));
    write(this.readouts.pfd_next,this.routeCue?this.routeCue.target.name??this.routeCue.target.id??`WP ${this.routeCue.index+1}`:'—');
    write(this.readouts.pfd_distance,this.routeCue?(this.routeCue.distanceM/1000).toFixed(2):'—');
    this.paintFlightPlan(e,m,Boolean(stale));
    return true;
  }
  speedText(mps){return finite(mps)?`${formatSpeed(mps,this.units)} ${unitSet(this.units).speed.label}`:'—';}
  // How fast the speed changes, from one received state to the next in the flight's own time, evened out over a second and a half.
  speedTrend(identity,epoch,speed,at){
    const kept=this.trend,dt=kept?at-kept.at:NaN;
    if(!finite(speed)||!finite(at)){this.trend=null;return null;}
    if(!kept||kept.identity!==identity||kept.epoch!==epoch||!(dt>=0&&dt<=2)){this.trend={identity,epoch,speed,at,rate:null};return null;}
    if(dt===0)return kept.rate;
    const measured=(speed-kept.speed)/dt;
    kept.rate=kept.rate===null?measured:kept.rate+(measured-kept.rate)*(1-Math.exp(-dt/1.5));
    kept.speed=speed;kept.at=at;
    return kept.rate;
  }
  // What the plan and the ground say about the height here: the guide, the control that answers for it, the height over the
  // ground and whether that is under the decision height. On the ground only what the lift-off goes to is said.
  heightGuide(entity,mission,telemetry,{stale,vertical,identity,epoch,time_s,wing}){
    if(mission.flown!==this.flown){this.flown=mission.flown;this.flownProfile=recordedProfile(mission.flown);}
    const points=mission.route_points??[],first=points[0],last=points.at(-1);
    const key=points.length?[identity,points.length,first.longitude_deg,first.latitude_deg,first.altitude_m,last.longitude_deg,last.latitude_deg,last.altitude_m].join('|'):'';
    if(key!==this.profileKey||epoch!==this.profileEpoch){this.profileKey=key;this.profileEpoch=epoch;this.profile=verticalProfile(points);this.onPlan=null;this.underDecision=false;this.offHeight={};}
    const height_m=finite(entity.height_m)?entity.height_m:null,airborne=entity.airborne!==false,speed_mps=groundSpeed(entity);
    const guide=stale||mission.holding?null:this.flownProfile?recordedGuidance(this.flownProfile,time_s,{altitude_m:entity.altitude_m,vertical_mps:vertical}):verticalGuidance(this.profile,{...entity,ground_speed_mps:speed_mps,vertical_mps:vertical},{kept:this.onPlan,height_m});
    this.onPlan=guide?.at_m??null;this.offHeight=heightAlert(guide,this.offHeight);
    this.underDecision=belowDecision({height_m,airborne,vertical_mps:vertical,kind:guide?.kind,was:this.underDecision});
    const cue=guide&&airborne?heightCue({rate_mps:guide.rate_mps,vertical_mps:vertical,speed_mps,tilt_deg:telemetry.tilt_deg,wing}):null;
    const words=heightWords(guide,{airborne,units:this.units});
    write(this.pfdHeight,words);updateField(this.pfdHeight,'hidden',!words);attr(this.pfdHeight,'data-off',String(this.offHeight.off));
    return {guide:airborne?guide:null,cue,height_m:stale?null:height_m,below:this.underDecision&&!stale};
  }
  // The speed and the altitude a hold or the autopilot is flying to, else the height the plan goes to. None is shown without one.
  selectedValues(entity,guide=null){
    const targets=this.hardware?.controls?.targets,packet=entity.actuator_observation;
    return {speed:finite(targets?.speed)?targets.speed:finite(packet?.commanded_speed_mps)?packet.commanded_speed_mps:null,
      altitude:finite(targets?.altitude)?targets.altitude:guide?.goal_m??null,planned:!finite(targets?.altitude)&&Boolean(guide)};
  }
  // Heard once for an aircraft, at the charge the flight room says it (drone_studio.js flightCues). Charged again, it may be told again.
  hearBattery(identity,soc){
    const level=batteryLevel(soc);
    if(this.batteryTold===identity){if(level==='ok')this.batteryTold=null;return;}
    if(level!=='critical')return;
    this.batteryTold=identity;this.onBatteryLow?.();
  }
  paintAlert(soc){
    const level=batteryLevel(soc),active=level==='low'||level==='critical';
    updateField(this.alert,'hidden',!active);
    if(!active)return;
    attr(this.alert,'data-level',level);write(this.alert,level==='critical'?'BATT CRITICAL':'BATT LOW');
  }
  paintSystemBars(t){
    const craft=this.propulsion?.craft,full=craft?.maxRpm??ROTOR_FULL_RPM;
    // Rotors that do not tilt have no nacelle to show.
    updateField(this.systemRows.tilt,'hidden',Boolean(craft&&!craft.tilting.length));
    const power=craft&&!craft.tilting.length?this.propulsion.data?.energy.power:null;
    updateField(this.systemRows.power,'hidden',!finite(power));write(this.readouts.power,fmt(power));
    const target=this.propulsion?.data?.tiltTarget;
    updateField(this.tiltTarget,'hidden',!finite(target));
    if(finite(target)){const left=`${Math.round(Math.max(0,Math.min(90,target))/.9)}%`;if(this.tiltTarget.style.left!==left)this.tiltTarget.style.left=left;}
    const rpm=finite(t.rotor_rpm)?t.rotor_rpm:finite(t.rotor_radps)?t.rotor_radps*60/(2*Math.PI):null;
    const soc=finite(t.battery_soc_pct)?t.battery_soc_pct:null;
    // The level is also said in the bar's attribute, so colour is never the only cue.
    const bars=[['battery',soc===null?null:soc/100,batteryLevel(soc)],['rpm',finite(rpm)?rpm/full:null,'ok'],['tilt',finite(t.tilt_deg)?t.tilt_deg/90:null,'ok']];
    for(const [key,fraction,level] of bars){
      const bar=this.systemBars[key],fill=bar.children[0],width=fraction===null?'0%':`${Math.round(Math.max(0,Math.min(1,fraction))*100)}%`;
      if(fill.style.width!==width)fill.style.width=width;
      attr(bar,'data-level',fraction===null?'none':level);
    }
  }
  // The nearest observed traffic, with range, bearing and height relative to this aircraft.
  paintTraffic(entity,nearby){
    const rows=this.trafficRows,here=entity;
    const list=Array.isArray(nearby)&&finite(here?.latitude_deg)&&finite(here?.longitude_deg)?nearby.filter(other=>other.entity_id!==here.entity_id&&finite(other.latitude_deg)&&finite(other.longitude_deg)).map(other=>{
      const north=(other.latitude_deg-here.latitude_deg)*111320,east=(((other.longitude_deg-here.longitude_deg+540)%360)-180)*111320*Math.cos(here.latitude_deg*degrees);
      return {other,range:Math.hypot(north,east),bearing:(Math.atan2(east,north)/degrees+360)%360};
    }).sort((a,b)=>a.range-b.range).slice(0,rows.length):[];
    const set=unitSet(this.units);
    write(this.trafficTitle,Array.isArray(nearby)?'TRAFFIC':'TRAFFIC —');
    rows.forEach((row,i)=>{
      const item=list[i];updateField(row,'hidden',!item);if(!item)return;
      const [name,range,bearing,height]=row.children,rel=finite(item.other.altitude_m)&&finite(here.altitude_m)?(item.other.altitude_m-here.altitude_m)*set.altitude.per_m:null;
      write(name,String(item.other.name??item.other.entity_id??'').split(':').pop());
      write(range,`${(item.range/1000).toFixed(1)} km`);write(bearing,`${String(Math.round(item.bearing)%360).padStart(3,'0')}°`);
      write(height,rel===null?'—':`${rel>=0?'+':'−'}${Math.round(Math.abs(rel))}`);
      attr(row,'data-stale',String(item.other.stale===true||item.other.quality==='stale'));
    });
  }
  paintFlightPlan(entity,mission,stale){
    const timing=mission.timing??{},progress=flightProgress(entity,mission,{stale,cue:this.routeCue});
    const clock=value=>navClock(value,timing.elapsed_clock);
    const values={remaining:finite(progress.remaining)?(progress.remaining/1000).toFixed(1):'—',ete:navDuration(progress.ete),eta:clock(progress.eta),elapsed:navDuration(progress.elapsed),
      planned_off:clock(timing.off_block_s),planned_takeoff:clock(timing.planned_takeoff_s),actual_takeoff:clock(timing.actual_takeoff_s),planned_landing:clock(timing.planned_landing_s)};
    for(const [key,value] of Object.entries(values)){write(this.readouts[key],value);attr(this.readouts[key],'title',value);}
    write(this.originName,mission.origin_name||mission.origin||'—');write(this.originId,mission.origin_id||'');
    attr(this.originBox,'title',[this.originName.textContent,this.originId.textContent].filter(Boolean).join(' / '));
    const notes={'PSU ROUTE ETA':'접근 순번 활성화와 동일한 남은 항로 ETA, 감속과 하강 포함','DATA STALE':'수신 지연, 예상 시간 계산 보류','NO ROUTE':'경로 미수신, 예상 시간 계산 불가','HOLD':'대기 중, 예상 시간 계산 보류','GROUND / NO AIR DATA':'지상 / 비행 상태 미수신, 예상 시간 대기','NO GROUND SPEED':'지상속도 미수신, 예상 시간 대기','LOW GROUND SPEED':'지상속도 부족, 예상 시간 계산 보류'};
    // What a flight by hand does not have (a route, a stand) is said as absent, not as unreceived.
    if(mission.hand_flown)notes['NO ROUTE']='항로 없는 비행, 예상 시간 없음';
    if(entity.airborne===false)notes['GROUND / NO AIR DATA']='지상, 이륙 뒤 예상 시간 계산';
    write(this.progressNote,notes[progress.note]??`${this.speedText(progress.speed)} 기준, 착륙과 대기 제외`);
    attr(this.progressNote,'title',progress.note==='PSU ROUTE ETA'?'접근 순번 요청 버튼도 이 ETA가 설정된 요청 시점 이하일 때 활성화':'남은 경로는 현재 위치부터 다음 WP와 이후 모든 경유점까지 재계산, ETA는 일정이나 허가가 아닌 현재 지상속도 기준 근사값');
    write(this.planClockLabel,mission.timing?(timing.elapsed_clock?'ELAPSED':'SIM KST'):'STATE');
    // Operational schedule seconds and native elapsed seconds must not be mixed.
    if(mission.timing)write(this.readouts.time,clock(timing.now_s));
  }
  // The places of the plan as the way that is flown, and where on it each of them lies. Worked out once for a plan.
  flownWay(places=[]){
    const key=places.map(p=>`${p?.longitude_deg},${p?.latitude_deg}`).join(';');
    if(this.planned?.key!==key){
      const points=places.every(p=>finite(p?.longitude_deg)&&finite(p?.latitude_deg))?flownPath(places.map((p,i)=>[p.longitude_deg,p.latitude_deg,0,i])):[];
      this.planned={key,points:points.map(([longitude_deg,latitude_deg])=>({longitude_deg,latitude_deg})),spots:spotsOn(points)};
    }
    return this.planned;
  }
  paintNav(entity,mission,nearby,heading,nearbyNote,stale=false) {
    const free=Boolean(mission.hand_flown),unknown=free?'—':'미수신';
    write(this.finalDestination,mission.destination_name||mission.destination||unknown);
    write(this.finalDestinationId,mission.destination_id&&mission.destination_id!==this.finalDestination.textContent?mission.destination_id:'');
    updateField(this.finalDestinationBox,'title',[this.finalDestination.textContent,this.finalDestinationId.textContent].filter(Boolean).join(' / '));
    const origin=this.groundMode?surfaceOrigin(mission.surface,entity):entity;
    const deckCentred=origin!==entity;
    const validOrigin=finite(origin?.latitude_deg)&&finite(origin?.longitude_deg),angle=this.headingUp?(heading??(deckCentred?0:null)):0;
    const valid=validOrigin&&finite(angle);
    if(this.groundMode)this.fitGroundRange(mission.surface,origin);
    attr(this.navRose,'transform',`rotate(${finite(angle)?+(-angle).toFixed(1):0} 100 100)`);
    attr(this.navRose,'visibility',finite(angle)?'visible':'hidden');
    attr(this.ownship,'transform',`rotate(${this.headingUp?0:(heading??0)} 100 100)`);
    const project=point=>{
      if(!valid||!finite(point?.latitude_deg)||!finite(point?.longitude_deg))return null;
      const north=(point.latitude_deg-origin.latitude_deg)*111320;
      const delta=((point.longitude_deg-origin.longitude_deg+540)%360)-180;
      const east=delta*111320*Math.cos(origin.latitude_deg*degrees),r=angle*degrees,scale=90/(this.rangeKm*1000);
      return [100+(east*Math.cos(r)-north*Math.sin(r))*scale,100-(east*Math.sin(r)+north*Math.cos(r))*scale];
    };
    const own=project(entity);
    attr(this.ownship,'visibility',!deckCentred&&finite(heading)?'visible':'hidden');
    const trackDeg=this.motionFrame?.velocity.track??null,going=valid&&!deckCentred&&!this.groundMode&&finite(trackDeg);
    attr(this.navTrack,'visibility',going?'visible':'hidden');
    if(going)attr(this.navTrack,'transform',`rotate(${(trackDeg-angle).toFixed(1)} 100 100)`);
    const around=value=>finite(value)?`${String(Math.round(value+360)%360).padStart(3,'0')}°`:'—';
    write(this.navCorners.heading,around(heading));write(this.navCorners.track,around(trackDeg));
    write(this.navCorners.speed,this.speedText(groundSpeed(entity)));write(this.navCorners.range,this.rangeButton.textContent);
    const points=(mission.route_points||[]).map(project).filter(Boolean);
    // The line turns where the aircraft does, along a curve; the marks stay at the places of the plan.
    const way=this.flownWay(mission.route_points),track=way.points.map(project),complete=track.every(Boolean)&&points.length===way.spots.length;
    const drawn=list=>list.map(p=>p.map(n=>Math.round(n*10)/10).join(',')).join(' ');
    attr(this.route,'points',drawn(complete?track:points));
    const cue=this.routeCue;
    attr(this.routeActive,'points',!cue?'':drawn(complete?track.slice(way.spots[cue.index-1],way.spots[cue.index]+1):points.slice(cue.index-1,cue.index+1)));
    const routeMarks=[],names=[];
    // A name that would lie on another is left off, the one flown to first of all.
    const named=(x,y,text)=>{
      const width=String(text).length*5.2;
      if(names.some(n=>Math.abs(n.y-y)<8&&x<n.x+n.width&&n.x<x+width))return false;
      names.push({x,y,width});return true;
    };
    if(valid)for(const [i,p] of [...points.entries()].sort((a,b)=>(b[0]===cue?.index)-(a[0]===cue?.index))){
      if(Math.hypot(p[0]-100,p[1]-100)>88)continue;
      const active=i===cue?.index,name=mission.route_points[i].name??String(i+1);
      routeMarks.push(['path',{d:`M${p[0]} ${p[1]-4.5} l4.5 4.5 l-4.5 4.5 l-4.5 -4.5 Z`,fill:active?'#ff5cf0':'#07121d',stroke:active?'#ff5cf0':'#e6edf2','stroke-width':1.2}]);
      if(named(p[0]+6,p[1]-4,name))routeMarks.push(['text',{class:'nav-name',x:p[0]+6,y:p[1]-4,fill:active?'#ff9cf6':'#e6edf2',text:name}]);
    }
    paintCockpitMarks(this.document,this.routeMarks,routeMarks);
    write(this.guidanceText,mission.holding?'HOLD / PLAN REFERENCE':!cue?'NO FLIGHT PLAN':stale?'PLAN STALE':`PLAN ${Math.round(cue.course).toString().padStart(3,'0')}°   XTK ${Math.abs(cue.crossTrackM).toFixed(0)} m ${cue.crossTrackM>5?'R':cue.crossTrackM< -5?'L':'ON PATH'}`);
    if(!this.groundMode){
      write(this.routeInfo,cue?`${cue.explicit?'지정 구간':'최근접 계획 구간'} ${cue.index}/${mission.route_points.length-1}`:free?'자유 비행':'항로 미수신');
      const fallback=mission.next_waypoint||mission.destination||unknown;
      const destination=cue?cue.target.name??cue.target.id??mission.next_waypoint??`WP ${cue.index+1}`:fallback;
      write(this.readouts.destination,typeof destination==='string'?destination:unknown);
      if(cue)write(this.readouts.distance,(cue.distanceM/1000).toFixed(2));
    }
    const contactMarks=[];
    const visibleContacts=(nearby||[]).filter(other=>other.entity_id!==entity.entity_id)
     .map(other=>({other,p:project(other)})).filter(({p})=>p&&Math.hypot(p[0]-100,p[1]-100)<=86)
     .sort((a,b)=>Math.hypot(a.p[0]-100,a.p[1]-100)-Math.hypot(b.p[0]-100,b.p[1]-100)).slice(0,80);
    for(const [order,{other,p}] of visibleContacts.entries()){
      const staleContact=other.stale===true||other.quality==='stale',color=staleContact?'#98a5aa':'#68e6e0';
      const bearing=finite(other.heading_deg)?other.heading_deg-angle:0;
      contactMarks.push(['path',{class:'cockpit-contact',d:'M0 -5.4 L4 4 L0 1.4 L-4 4 Z',
       transform:`translate(${p[0]} ${p[1]}) rotate(${bearing})`,fill:staleContact?'none':color,stroke:color,'stroke-width':1,
       'data-contact-id':other.entity_id}]);
      const label=String(other.name??other.entity_id??'').split(':').pop();
      // Those the list beside the map names are named on it.
      if(order<this.trafficRows.length&&named(p[0]+6,p[1]-4,label))contactMarks.push(['text',{class:'nav-name',x:p[0]+6,y:p[1]-4,fill:color,text:label}]);
    }
    paintCockpitMarks(this.document,this.contacts,contactMarks);
    this.paintTraffic(entity,nearby);
    // The inner ring is half the range; the rose edge is the range itself, which the range key names.
    write(this.ringLabels.children[0],this.groundMode?`${Math.round(this.rangeKm*500)} m`:`${+(this.rangeKm/2).toFixed(2)} km`);
    if(!this.groundMode)write(this.navStatus,!valid?'위치 / 방위 미수신':!Array.isArray(nearby)?free?`단독 비행, ${points.length?'항로 표시':'항로 없음'}`:'주변 교통 미수신':`관측 교통 ${visibleContacts.length}${nearbyNote?' (최신 관측)':''}, ${points.length?'항로 표시':free?'항로 없음':'항로 미수신'}`);
    const allocation=mission.surface;
    write(this.navSurface,allocation?`${allocation.name??allocation.id??''} / ${allocation.stale?'수신 지연':allocation.assigned?'배정':'계획'}\nFATO ${allocation.fato??allocation.liveFato??allocation.plannedFato??'—'}  /  주기장 ${allocation.gate??allocation.liveGate??allocation.plannedGate??'—'}`:free?'지상 배정 없음':'지상 배정 미수신');
    updateField(this.navSurface,'title',allocation?`계획 FATO ${allocation.plannedFato??'—'} / 주기장 ${allocation.plannedGate??'—'}, ${allocation.instruction??'배정은 이동 허가 아님'}`:'');
    for(const [key,label] of [['destination',this.groundMode?'주기장':'NEXT'],['distance',this.groundMode?'FATO':'TO WPT']]){
      const metric=this.screens.nav.querySelector(`.cockpit-metric-${key}`);
      write(metric.querySelector('.cockpit-metric-label'),label);
      write(metric.querySelector('small'),key==='distance'&&!this.groundMode?'km':'');
    }
    const surfaceMarks=[];
    for(const node of [this.route,this.routeActive,this.routeMarks])attr(node,'visibility',this.groundMode?'hidden':'visible');
    if(this.groundMode){
      const chart=mission.surface;
      for(const path of chart?.paths??[])surfaceMarks.push(['polyline',{points:path.map(project).filter(Boolean).map(p=>p.join(',')).join(' '),fill:'none',stroke:'#71878c','stroke-width':2}]);
      const taxi=(chart?.taxiPath??[]).map(project).filter(Boolean),routeColor=chart?.taxiGranted?'#70dbc1':'#ffde78';
      if(taxi.length>1){
       surfaceMarks.push(['polyline',{points:taxi.map(p=>p.join(',')).join(' '),fill:'none',stroke:routeColor,'stroke-width':2.8,'data-ground-route':'assigned'}]);
       let spacing=0;
       for(let i=1;i<taxi.length;i++){const a=taxi[i-1],b=taxi[i],dx=b[0]-a[0],dy=b[1]-a[1];spacing+=Math.hypot(dx,dy);
        if(spacing<12&&i<taxi.length-1)continue;spacing=0;
        surfaceMarks.push(['path',{d:'M-2 -3 L2 0 L-2 3',fill:'none',stroke:routeColor,'stroke-width':1.5,transform:`translate(${(a[0]+b[0])/2} ${(a[1]+b[1])/2}) rotate(${Math.atan2(dy,dx)*180/Math.PI})`}]);
       }
      }
      for(const occupied of chart?.occupied??[]){const p=project(occupied);if(!p)continue;
       surfaceMarks.push(['circle',{cx:p[0],cy:p[1],r:Math.max(2,(occupied.radius_m??7)/(this.rangeKm*1000)*85),fill:'#e7824033',stroke:'#ffa568','stroke-width':1,'data-ground-occupant':occupied.aircraft_id}]);
      }
      for(const place of chart?.places??[]){
        const p=project(place);if(!p)continue;
        const assigned=place.id===(place.kind==='gate'?chart.gate:chart.fato),color=assigned?'#ffde78':place.kind==='gate'?'#70dbc1':'#8fcde8';
        const radius=Math.max(2,place.radius*90/(this.rangeKm*1000));
        surfaceMarks.push(['circle',{cx:p[0],cy:p[1],r:radius,fill:assigned?'#555035':'#142731',stroke:color,'stroke-width':assigned?1.6:.7}]);
        surfaceMarks.push(['text',{x:p[0],y:p[1]-radius-1.6,'text-anchor':'middle',fill:color,class:'nav-name',text:place.id}]);
      }
      write(this.readouts.destination,chart?.gate??'미할당');
      write(this.readouts.distance,chart?.fato??'미할당');
      write(this.routeInfo,chart?`${chart.name}: ${chart.stale?'배정 수신 지연':chart.assigned?'관제 배정':chart.planned?'계획 배정':'배정 미수신'}`:'주변 지상 도면 없음');
      if(!chart?.taxiPath?.length)write(this.navStatus,chart?.geometryAvailable?(deckCentred?`목적지 중심, 기체 ${(chart.distance_m/1000).toFixed(1)} km 밖, 노랑: 지정 위치`:'기체 중심, 노랑: 지정 위치, 이동 허가 아님'):free?'지상 도면 없음':'배정 도면 미수신');
      else write(this.navStatus,chart.taxiGranted?'초록: 배정 이동 경로, 주황: 기체 점유':'노랑: 배정 경로, 이동 허가 대기, 주황: 점유');
      if(deckCentred&&own){const dx=own[0]-100,dy=own[1]-100,n=Math.hypot(dx,dy)||1;surfaceMarks.push(['path',{d:'M0 -4 L4 4 L-4 4 Z',fill:'#fff',transform:`translate(${100+dx/n*84} ${100+dy/n*84}) rotate(${Math.atan2(dy,dx)*180/Math.PI+90})`}]);}
    }
    paintCockpitMarks(this.document,this.surface,surfaceMarks);

  }
  setScreenFocus(id){
    this.focusScreen=Object.hasOwn(this.screens,id)?id:null;
    if(this.focusScreen)this.onScreenFocus();
    this.hardware?.refresh();
    for(const [key,screen] of Object.entries(this.screens)){
      const selected=key===this.focusScreen;screen.setAttribute('data-focused',String(selected));
      const button=this.focusButtons[key];
      button.textContent=selected?'원위치':'확대';button.setAttribute('aria-pressed',String(selected));
    }
  }
  close() {
    this.setScreenFocus(null);
    if(this.cameraEnabled)this.setCameraEnabled(false);
    this.propulsion?.mount(null);
    this.navSurface.textContent='지상 배정 미수신';this.navSurface.title='';
    this.active=false;this.root.hidden=true;this.refreshDockVisibility();this.viewControls.hidden=this.displayControls.hidden=true;this.setDockExpanded(false);this.identity=null;this.motionFrame=null;this.lastPaint=-Infinity;
    this.groundFitKey=null;this.rangeUserSet=false;
    for(const node of Object.values(this.readouts))node.textContent='—';
    this.setControlInputs(null);
    for(const node of [this.originName,this.finalDestination])node.textContent='—';
    this.originId.textContent=this.finalDestinationId.textContent='';
    this.progressNote.textContent='경로와 시간 미수신';
    this.route.setAttribute('points','');this.routeActive.setAttribute('points','');this.routeMarks.replaceChildren();this.courseBug.setAttribute('visibility','hidden');this.contacts.replaceChildren();this.surface.replaceChildren();
    for(const node of [this.attitude,this.ladder])node.setAttribute('visibility','hidden');this.horizonMissing.setAttribute('visibility','visible');
    for(const node of [this.cdi,this.trackMark,this.fpm,this.vsiPointer,this.bankPointer])node.setAttribute('visibility','hidden');
    this.pfdGuidance.textContent='NO FLIGHT PLAN';this.trend=null;this.alert.hidden=true;
    for(const drum of [this.speedDrum,this.altDrum])drum.paint(NaN);
    for(const node of [this.readouts.speed,this.readouts.altitude])node.setAttribute('data-rolled','false');
    for(const node of [this.corridor,this.speedTape.trend,this.speedTape.bug,this.altTape.trend,this.altTape.bug])node.setAttribute('visibility','hidden');
    this.speedTarget.textContent=this.altTarget.textContent='';
    for(const bar of Object.values(this.systemBars)){bar.children[0].style.width='0%';bar.setAttribute('data-level','none');}
    this.status.textContent='미수신';
  }
  destroy() {
    this.close();this.destroyed=true;
    const descendants = node => [node, ...Array.from(node.children).flatMap(descendants)];
    for(const node of [...descendants(this.root),...descendants(this.toolbar),...descendants(this.viewControls),...descendants(this.displayControls)]){
      node.onclick=null;node.onwheel=null;node.onpointerdown=null;node.ondblclick=null;node.onkeydown=null;
    }
    this.root.remove();this.toolbar.remove();this.viewControls.remove();this.displayControls.remove();
  }
}


