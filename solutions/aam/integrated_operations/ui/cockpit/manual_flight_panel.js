// A flight by hand on the map: what the pilot flies with (keyboard, touch circles, joystick), and the strip under it, which
// is that of every flight (shell/flight_strip.js). Presentation and input only: the session (manual_flight_session.js)
// sends the commands and supplies the snapshots.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {enable, segmented} from '../../../../../platform/web/design_system/parts.js';
import {batteryLevel, figure, heightOverGround} from '../../../../../platform/web/flight_readouts.js';
import {distanceM} from '../../../../../platform/web/flight_plan.js';
import {ManualFlightInput,LEVER,flightState} from './manual_flight_input.js';
import {KeyHints} from '../../../flight_simulation/ui/key_hints.js';
import {JoystickSetupPanel} from '../../../../../platform/web/joystick_setup_panel.js';
import {FlightStrip, flownClock} from '../../../../../platform/web/shell/flight_strip.js';
import {TouchSticks, prefersTouch, HOVER_MARKS, WING_MARKS} from '../../../../../platform/web/shell/touch_sticks.js';

const STICKS={
  multirotor:{names:[['상승','하강','왼쪽 회전','오른쪽 회전','고도와 회전'],['전진','후진','왼쪽 이동','오른쪽 이동','전후와 좌우']],marks:HOVER_MARKS},
  fixed_wing:{names:[['출력 증가','출력 감소','왼쪽 회전','오른쪽 회전','출력과 회전'],
    ['기수 내림','기수 들기','왼쪽 기울임','오른쪽 기울임','피치와 롤']],marks:WING_MARKS},
};
const KMH=3.6, READ_MS=200, STOOD_S=1;
const SPACE={key:'스페이스',code:'Space',sound:'none'};
const SOURCES=[{id:'keyboard',label:'키보드'},{id:'screen',label:'화면 스틱'},{id:'joystick',label:'조이스틱'}];
const level=pct=>({critical:'critical',low:'caution'})[batteryLevel(pct)]??null;

export class ManualFlightPanel {
  // groundAt(position) -> the height of the ground there, or null. onSource(): another input was chosen.
  constructor({document=globalThis.document,target=globalThis.window,onCommand=()=>{},onPause=()=>{},onExit=()=>{},onResume=()=>{},
    onLook=()=>{},onAction=()=>{},onHold=()=>{},onAgain=()=>{},onRecords=()=>{},groundAt=()=>null,storage,getGamepads,host=null}={}){
    Object.assign(this,{document,window:target,storage,getGamepads,onPause,onResume,onExit,onAction,onAgain,onRecords,groundAt,host});
    this.input=new ManualFlightInput({target,getGamepads,storage,onChange:onCommand,onReturn:onResume,onLook,
      onAction:(action,amount)=>this.handleAction(action,amount,onAction,onResume,onHold),
      onSuspend:reason=>{this.setStatus('held',reason==='transport'?'서버 응답 지연, 자동 재개 대기':'일시정지');onPause(reason);}});
    this.opened=false;this.seated=false;this.root=null;this.strip=null;this.exitAllowed=true;this.day=false;this.sample=null;this.way=null;this.result=null;
    this.setStatus('idle','대기');
    this.visibility=()=>{if(document.hidden)this.input.blur();else this.input.focus();};document.addEventListener?.('visibilitychange',this.visibility);
  }
  // What the engine and the browser say is happening, and the words for it: idle, preparing, linking, active, held, closed.
  setStatus(state,text=''){
    this.state=state;this.text=text;
    if(state!=='active' && this.touch)this.syncTouch();
    this.paintStrip();
  }
  // `false`: in the air before the permission to leave. No automatic pilot of the day could fly it on, so it is landed first.
  allowExit(allowed){
    if(this.exitAllowed===allowed)return;
    this.exitAllowed=allowed;this.paintStrip();
  }
  // Another way of flying: the keys, the circles on the screen (in the seat the stick and the lever of the cabin) or a stick.
  setSource(value){
    if(!SOURCES.some(({id})=>id===value))return;
    if(value==='joystick'){
      this.settingsRows();
      if(!this.settingsVisible)this.onAction('control_settings');
      this.fold.open=true;
      this.beginTuning();
      this.sourceChoice.set(value);
      return;
    }
    if(this.joystick?.isOpen)this.endTuning();
    this.applySource(value);
  }
  applySource(value){
    this.releaseStick();this.input.setSource(value);this.sourceChoice?.set(value);
    if(value==='screen'&&this.opened)this.setupTouch(true);
    this.paint();
  }
  // The rows of a pilot in the settings, 조종 (view_settings_window.js): what flies the aircraft, and the joystick, folded.
  settingsRows(){
    if(this.rows)return this.rows;
    const e=(tag,attrs,...children)=>buildElement(this.document,tag,attrs,...children);
    this.sourceChoice=segmented(this.document,{items:SOURCES,value:this.input.source,label:'조종 입력',onChange:value=>this.setSource(value)});
    const joystick=this.stickPanel();
    this.fold=e('details',{class:'joy-fold set-fold'},e('summary',{text:'조이스틱 설정'}),joystick.root);
    this.fold.ontoggle=()=>{if(this.fold.open)this.beginTuning();else this.endTuning();};
    return this.rows=[e('div',{class:'joy-source adt-line'},e('span',{text:'조종 입력'}),this.sourceChoice.root),this.fold];
  }
  settingsOpened(){this.settingsVisible=true;this.sourceChoice?.set(this.input.source);if(this.fold?.open)this.beginTuning();}
  settingsClosed(){this.settingsVisible=false;this.endTuning();}
  stickPanel(){
    return this.joystick??=new JoystickSetupPanel({document:this.document,window:this.window,
      storage:this.storage,getGamepads:this.getGamepads,
      onApply:(profile,pad)=>{
        this.input.selectPad(pad.index,pad.id);
        this.input.setProfile(profile);
        this.applySource('joystick');
      },
      onClose:()=>{
        if(this.fold)this.fold.open=false;
        this.sourceChoice?.set(this.input.source);
        if(this.input.source==='joystick')this.input.finishTuning();
        this.releaseTuning();
      }});
  }
  // The aircraft is held while the bindings are changed. Finding an axis means pushing the stick to its stop, and doing
  // that to a flying aircraft is exactly what the pilot is not asking for.
  beginTuning(){
    const joystick=this.stickPanel();
    if(this.opened&&this.input.active){this.tuningHeld=true;this.input.suspend('tuning');}
    if(joystick.isOpen)return joystick;
    try{joystick.open();}catch(error){this.releaseTuning();throw error;}
    return joystick;
  }
  endTuning(){if(this.joystick?.isOpen)this.joystick.close();else this.releaseTuning();}
  releaseTuning(){
    if(!this.tuningHeld)return;
    this.tuningHeld=false;this.onResume?.();
  }
  // Buttons on the stick reach the rest of the application through here. Flight
  // modes are already applied in the input, because they belong to the command
  // that leaves on the same tick; what is left is the view and the session.
  handleAction(action,amount,onAction,onResume,onHold=()=>{}){
    // `hold_off` lets a pilot give both holds up with one button instead of remembering which one is on.
    if(action==='hold_altitude'||action==='hold_position'||action==='hold_off'){
      onHold(action==='hold_off'?'off':action.slice(5));
      return;
    }
    if(action==='pause'){this.toggle();return;}
    onAction(action,amount);
  }
  toggle(){if(this.input.active)this.input.suspend();else this.onResume();}
  setupTouch(asked=false){
    const primary=prefersTouch(this.window);
    if(this.touch || (!primary && !(asked && this.window?.navigator?.maxTouchPoints)))return;
    this.touchBlocked=false;
    const input=this.input;
    this.touch=new TouchSticks({document:this.document,target:this.window,label:'터치 조종',
      canMove:()=>this.canTouch(),
      onChange:axes=>{
        if(input.source!=='screen')return;
        const {yaw,lift,stick}=input;
        input.setYaw(axes?.lx ?? 0);
        input.setLift(axes?.ly ?? 0);
        input.setStick(axes?.rx ?? 0,-(axes?.ry ?? 0));
        // Send starts, stops and reversals as one complete sample. Travel
        // in the same direction stays on the normal sampling clock.
        if(this.canTouch() && (Math.sign(yaw)!==Math.sign(input.yaw) || Math.sign(lift)!==Math.sign(input.lift) ||
           Math.sign(stick.x)!==Math.sign(input.stick.x) || Math.sign(stick.y)!==Math.sign(input.stick.y))) input.onKey?.();
      }});
    this.stickMode=null;this.paintSticks();
    this.touchHost=buildElement(this.document,'section',{class:'manual-touch','aria-label':'터치 조종'},this.touch.root);
    this.document.body.append(this.touchHost);
    if(primary && input.source==='keyboard'){input.setSource('screen');this.sourceChoice?.set('screen');}
  }
  canTouch(){
    return this.opened && this.input.active && this.state==='active' && this.input.source==='screen' &&
      !this.touchBlocked && !this.result && !this.document.hidden;
  }
  syncTouch(){
    if(!this.touch)return;
    const screen=this.input.source==='screen',show=this.canTouch();
    this.touch.enable(show);
    const pilot=String(screen&&this.opened);
    if(this.touchHost.getAttribute('data-pilot')!==pilot)this.touchHost.setAttribute('data-pilot',pilot);
    if(this.touchHost.hidden===show)this.touchHost.hidden=!show;
    if(this.touch.root.hidden===show)this.touch.root.hidden=!show;
  }
  releaseStick(){this.touch?.cancel();this.input.setStick(0,0);this.input.setThrottleRate(0);this.input.setLift(0);}
  // What a push does is drawn and named for the way the aircraft flies now, as in the flight room.
  paintSticks(){
    if(!this.touch||this.stickMode===this.input.mode)return;
    this.stickMode=this.input.mode;
    const {names,marks}=STICKS[this.stickMode];
    this.touch.describe(...names);this.touch.mark(...marks);
  }
  paint(){
    this.paintSticks();
    if(this.touch)this.syncTouch();
    this.paintStrip();
  }
  // In the cockpit the strip is small and between the instruments (cockpit_panel.css).
  setSeated(on){this.seated=Boolean(on);this.strip?.compact(this.seated||Boolean(this.touch));}
  // On the wing the lever sets a speed, and the flight says which one it keeps, in m/s; null otherwise.
  get heldSpeed(){const {mode,motion}=this.input;return mode==='fixed_wing'&&motion?.held>0?motion.held:null;}
  turnWing(){if(this.input.turnWing())this.onAction('wing');this.focusControls();this.paint();}

  // The keys of a first flight, as in a flight room; not in the cockpit, where the instruments stand.
  paintHints(){
    this.hints?.show(Boolean(this.state==='active'&&this.input.source==='keyboard'&&!this.seated&&!this.touch&&!this.result),this.input.mode==='fixed_wing'?WING_MARKS:HOVER_MARKS);
    if(this.hints?.root)for(const code of this.input.keys)this.hints.used(code);
  }
  paintStrip(){
    const {strip,input,state}=this;
    if(!strip)return;
    this.paintHints();
    if(this.result){this.paintResult();return;}
    const active=state==='active'&&input.active,held=state==='held',wing=input.mode==='fixed_wing',ready=input.wingReady;
    // The change to the wing is over once the cruise was reached: whoever only flies slower after that turns the rotors up a
    // little too, and still reads where the flight is to land.
    const tilting=flightState(input.mode,input.motion?.tilt)==='transition';
    this.cruised=wing&&(this.cruised||!tilting);
    const turning=tilting&&!this.cruised||input.braking,ground=this.sample?.ground_handling;
    const standing=this.sample&&!this.sample.airborne,guided=Boolean(this.sample?.autopilot?.enabled);
    const idle=!active?this.text||'준비 중':guided?'자동 비행 중':ground?.locked?'승객 탑승 중':null;
    // Blue goes the way of a flight, as in a flight room: 이륙, 순항 전환, 착륙 전환, 착륙. An aircraft of the day leaves its
    // stand by hand, after its permission: no 이륙 there.
    const turn={id:'wing',label:wing?'착륙 전환':'순항 전환',icon:'swap',key:'T',code:'T',sound:'none',disabled:Boolean(idle)||!ready,
      reason:idle??(standing?'이륙 뒤 가능':`고도 ${LEVER.rise_m} m부터`),press:()=>this.turnWing()};
    const up=standing||input.assist==='takeoff';
    const lift={id:up?'takeoff':'land',...SPACE,label:up?'이륙':'착륙',icon:up?'arrow':'pad',disabled:Boolean(idle||input.assist||turning||input.source==='joystick'),
      reason:idle??(input.source==='joystick'?'스로틀로 조종':input.assist?(input.assist==='takeoff'?'이륙 중':'착륙 중'):'착륙 전환 중'),press:()=>this.begin(up?'takeoff':'landing')};
    if(wing)this.winged=true;else if(standing)this.winged=false;
    const first=wing||this.day&&standing||!this.winged&&!up&&!turn.disabled&&input.assist!=='landing',both={...turn,key:'T, 스페이스',code:'Space'};
    strip.next(first?both:lift);strip.steps(wing||this.day&&standing?[]:[first?{...lift,key:null,code:null}:turn]);
    strip.play(state==='closed'?null:{paused:held,disabled:!active&&!held,press:()=>{this.toggle();this.focusControls();}});
    strip.end({label:!this.exitAllowed?'착륙 후 종료':this.day?'자동 비행으로':'비행 종료',press:()=>this.onExit()});
    enable(strip.endNode,this.exitAllowed,'이동 허가 전 이륙, 착륙 후 종료');
    strip.word(!active?this.text:ground?.locked?'승객 탑승 중':input.source==='joystick'&&input.pickup?`스로틀을 ${Math.round(input.throttle*100)}%에 맞추세요`:turning?[wing?'순항 전환 중':'착륙 전환 중',this.wayWord()].filter(Boolean).join(', '):input.assist==='takeoff'?'이륙 중'
      :input.assist==='landing'?'착륙 중':standing&&(this.day||input.source==='joystick')&&!(input.throttle>.02)?(input.source==='screen'&&this.touch?'왼쪽 원을 위로 밀어 이륙':input.source==='joystick'?'스로틀을 올려 이륙':'W 키로 이륙')
      :this.wayWord(),
      {tone:held?'caution':'info'});
    this.paintReadings();
  }
  // Where the flight is to land: how far and which way, until the aircraft is over it.
  wayWord(){
    const {way}=this;
    if(!way?.name)return null;
    if(way.metres<15)return `${way.name} FATO 위`;
    const far=way.metres>=1000?`${(way.metres/1000).toFixed(1)} km`:`${Math.round(way.metres/10)*10} m`;
    // On the wing the change back takes its way: it is said in time.
    if(this.input.mode==='fixed_wing'&&way.metres<this.input.brakeWay+200)return `${way.name} ${far}, 착륙 전환`;
    return `${way.name} ${far}, 방향 ${Math.round(way.bearing)%360}°`;
  }
  begin(assist){if(this.input.begin(assist))this.onAction(assist);this.focusControls();this.paint();}
  // Space: the blue button.
  pressNext(){
    const node=this.strip?.button('next');
    if(node&&!node.hidden&&!node.disabled&&node.getAttribute('aria-disabled')!=='true')node.click();
  }
  // Down and still: what the flight came to stands in the strip, as after every other flight.
  paintResult(){
    const {strip,result}=this;
    if(result.shown===strip)return;
    result.shown=strip;this.shape='result';
    const km=result.metres>=1000;
    strip.readings([{id:'time',label:'비행 시간'},{id:'distance',label:'비행 거리',unit:km?'km':'m'},{id:'left',label:'남은 배터리',unit:'%'}]);
    strip.set('time',flownClock(result.seconds));strip.set('distance',km?(result.metres/1000).toFixed(1):String(Math.round(result.metres)));
    strip.set('left',figure(result.battery),{level:level(result.battery)});
    strip.word(result.place?`착륙 완료, ${result.place}`:'착륙 완료');strip.play(null);strip.end(null);
    strip.next({id:'again',...SPACE,icon:'redo',label:'다시 비행',press:()=>this.onAgain()});
    strip.steps([{id:'takeoff',icon:'arrow',label:'이어서 이륙',sound:'none',press:()=>{this.dropResult();this.begin('takeoff');}},
      {id:'records',label:'비행 기록',press:()=>this.onRecords()}]);
  }
  dropResult(){if(this.result){this.result=null;this.stood=0;this.shape=null;this.syncTouch();}}
  paintReadings(){
    const {strip,sample}=this,now=globalThis.performance?.now?.()??0;
    if(!strip||!sample)return;
    const kept=this.heldSpeed,shape=kept===null?'plain':'kept';
    if(shape!==this.shape){
      this.shape=shape;this.readAt=-Infinity;
      strip.readings([{id:'height',label:'고도',unit:'m'},{id:'speed',label:'속도',unit:'km/h'},
        ...(kept===null?[]:[{id:'kept',label:'유지 속도',unit:'km/h'}]),{id:'heading',label:'방향',unit:'°'},{id:'battery',label:'배터리',unit:'%'}]);
    }
    // The figures change by themselves too fast to read: five times a second.
    if(now-this.readAt<READ_MS)return;
    this.readAt=now;
    const {altitude_m=null}=sample.position??{},height=heightOverGround({altitude_m,ground_m:this.groundAt(sample.position),standing:!sample.airborne});
    strip.set('height',figure(height??altitude_m));
    strip.set('speed',figure(Number.isFinite(sample.speed_mps)?sample.speed_mps*KMH:null));
    if(kept!==null)strip.set('kept',figure(kept*KMH));
    strip.set('heading',figure(Number.isFinite(sample.heading_deg)?(Math.round(sample.heading_deg)+360)%360:null));
    strip.set('battery',figure(sample.battery_pct),{level:level(sample.battery_pct)});
  }
  // The flight as it is drawn, with every picture.
  read(sample){
    const step=sample.time_s-this.flown.at,before=this.sample?.position;
    // What the flight came to, for the list of flights: the time since it was handed over and the way through the air.
    // The time of a flight is that from its first lift-off to its standstill, as in a flight room. A picture that comes late
    // counts whole, with the line from the place before it: a busy computer had made 1.2 km out of 3.1.
    if(step>0){
      if(sample.airborne||this.flown.metres>0&&!this.result)this.flown.seconds+=step;
      const line=step>1&&before&&sample.position?distanceM(before,sample.position):NaN;
      if(sample.airborne)this.flown.metres+=Number.isFinite(line)?line:step*(sample.speed_mps||0);
    }
    this.flown.at=sample.time_s;
    this.sample=sample;
    if(sample.airborne){this.dropResult();this.stood=0;}
    else if(!this.day&&!this.result&&this.flown.metres>5&&step>0&&step<5){
      this.stood=(sample.speed_mps??0)<.3?(this.stood??0)+step:0;
      if(this.stood>STOOD_S){
        this.result={seconds:this.flown.seconds,metres:this.flown.metres,battery:sample.battery_pct,place:this.way?.metres<60?this.way.name:null};
        this.syncTouch();this.paintStrip();
      }
    }
  }

  open(){
    this.opened=true;this.shape=null;this.sample=null;this.way=null;this.result=null;this.stood=0;this.flown={seconds:0,metres:0,at:NaN};this.exitAllowed=true;
    this.strip??=new FlightStrip(this.document,this.host??this.document.getElementById?.('map-stage')??this.document.body,{id:'manual-strip'});
    this.root=this.strip.root;this.root.setAttribute('tabindex','-1');
    let storage=this.storage;try{storage??=this.window?.localStorage;}catch{/* a browser that keeps nothing */}
    this.hints??=new KeyHints(this.document,this.root.parentNode,{say:ko=>ko,storage});
    this.setupTouch();this.input.start();this.setStatus('preparing','비행 준비 중');this.setSeated(this.seated);this.paint();
    this.focusControls();
  }
  // While a window lies over the page it owns the keyboard: pulling focus back to the strip would close the pilot out of
  // the control that is being set.
  focusControls(){if(this.joystick?.isOpen||!this.opened||this.document.hidden||!this.input.active)return;this.root?.focus?.({preventScroll:true});}
  tick(seconds,blocked=false){
    if(this.joystick?.isOpen)return null;
    // Release before sampling the next command when authority changes.
    this.touchBlocked=blocked;
    if(blocked)this.touch?.enable(false);
    else if(this.input.source==='screen' && this.touch?.confirm()===false){
      this.input.setYaw(0);this.input.setLift(0);this.input.setStick(0,0);
    }
    const command=this.input.update(seconds);
    this.paint();
    return command;
  }
  close(){
    this.opened=false;this.input.returnOnFocus=false;this.input.suspend();this.releaseStick();this.tuningHeld=false;
    this.endTuning();
    this.touchBlocked=false;this.syncTouch();
    this.hints?.destroy();this.hints=null;
    this.strip?.destroy();this.strip=null;this.root=null;this.sample=null;
  }
  destroy(){this.close();this.touch?.destroy();this.touchHost?.remove();this.joystick?.destroy();this.joystick=null;this.input.destroy();this.document.removeEventListener?.('visibilitychange',this.visibility);}
}
