// User input only. Authoritative motion remains in the runtime, never in this module.
import {loadProfile, mapPad, selectedPad} from '../../../../../platform/web/joystick_profile.js';

const SOURCES = ['keyboard', 'screen', 'joystick'];
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// What the keys do to the power lever. A key asks for a climb or a speed and lets go of it when it is let go, as in
// the flight room; the lever itself is what the hand flight takes (manual_bridge.cpp): at `hold` the height is held,
// close round it a slow climb is, and beyond that the lever is power. The hand therefore steers the lever by the climb
// the aircraft really has. On the wing the lever sets the speed as its square root, and stays where the keys left it.
export const LEVER = Object.freeze({
  hold: .10, climb_mps: 4, descent_mps: 2.5, land_mps: .6, near_m: 8, fine: .25, still_mps: .7,
  wing: .9, wing_least: .65, wing_step: .03,
  idle: .102,          // on the deck the rotors idle up to here (manual_bridge.cpp)
  rise_m: 15,          // the wing is taken from this height over the place of departure (manual_bridge.cpp)
  slowed_mps: 3,       // back from the wing the aircraft brakes by itself down to here, at brake_mps2
                       // from first to last (seen 2026-12-30: 2 km from 60 m/s, the tilt included)
  brake_mps2: .9,
  lifted_m: 20,        // a take-off by one press ends here, high enough for the wing
});
export function liftLever(want, climb) {
  if (!want && !(Math.abs(climb) > LEVER.still_mps)) return LEVER.hold;
  if (Math.abs(want) && Math.abs(want) <= 1) return want > 0 ? .13 : .07;
  const short = want - climb;
  return want > 0 || !want && climb < 0 ? clamp(.2 + .03 * short, .13, .26) : clamp(.058 + .004 * short, .048, .065);
}
// A lever that stays where a hand leaves it: a stick's, or the one in the cabin. The flight takes a steady climb only
// between .07 and .13 of its lever, falls below that and only gains speed above it, so a hand that was given the bare
// number had a twentieth of the travel to fly with (measured 2026-12-31, docs/adr/20261231_even_throttle.md). Every part of
// the travel is worth the same here: the climb in vertical flight, with the height held in the middle, and the speed on
// the wing, from the slowest it carries to the fastest.
export const GRADE = Object.freeze({
  middle: .5, rest: .02,            // the height is held this far to either side of the middle
  climb_mps: 4,                     // at both ends
  band_up: .8, band_down: .6,       // the climbs the flight keeps by itself, at .13 and .07 of its lever
  edge: .002, width: .028, back: .1,
  near: .8, far: 1.2,                // the band takes over this close to the climb asked for, and lets go this far from it
  up: .185, up_per_mps: .055, up_least: .132, up_most: .45,          // thrust beyond the band: where it carries a steady climb,
  down: .058, down_per_mps: .004, down_least: .046, down_most: .066, // or descent, and what a metre a second amiss is worth
  trim_up: .012, trim_down: .0015, trim_s: 3,                       // what is still missing after that, for each second
  gather_mps2: 2, turn_mps: .8,
  lead_s: .4, lead_smooth_s: .15,   // thrust comes back slowly: the climb is taken as it will be this much later
  bare_up: .2, bare_down: .04,      // one moment out of the band: the flight forgets what its hold had gathered
  flare_m: 4, flare_per_m: .35,     // over a deck the descent is no more than land_mps from here down, and eases into it
  held: .03, let_go: .08,           // a hold keeps the lever's number until the hand moves it, and then sees it move
});
export function climbOfLever(lever) {
  const from = lever - GRADE.middle, past = Math.abs(from) - GRADE.rest;
  return past > 0 ? Math.sign(from) * GRADE.climb_mps * Math.min(1, past / (GRADE.middle - GRADE.rest)) : 0;
}
export function leverOfClimb(climb) {
  const share = clamp(climb / GRADE.climb_mps, -1, 1);
  return GRADE.middle + (share && Math.sign(share) * GRADE.rest) + share * (GRADE.middle - GRADE.rest);
}
const speedOfLever = lever => (LEVER.wing_least + (1 - LEVER.wing_least) * lever) ** 2;
const leverOfSpeed = throttle => clamp((Math.sqrt(throttle) - LEVER.wing_least) / (1 - LEVER.wing_least), 0, 1);
// Where an aircraft stands between hovering and the wing: what the button of the T key says.
export const flightState = (mode, tilt = 0) => mode === 'fixed_wing' ? tilt >= 85 ? 'cruise' : 'transition' : tilt <= 5 ? 'vertical' : 'transition';

export class ManualFlightInput {
  constructor({target=globalThis.window,onChange=()=>{},onSuspend=()=>{},onReturn=()=>{},onLook=()=>{},onAction=()=>{},getGamepads,storage}={}) {
    Object.assign(this,{target,onChange,onSuspend,onReturn,onLook,onAction});this.keys=new Set();this.throttle=0;this.lever=0;this.motion=null;this.mode='multirotor';this.source='keyboard';this.active=false;
    // Injected so the mapping can be exercised without a device attached.
    this.getGamepads=getGamepads??(()=>{try{return globalThis.navigator?.getGamepads?.()??[];}catch{return [];}});
    this.storage=storage;this.padIndex=null;this.profile=loadProfile('',storage);this.padState=null;
    this.down=e=>this.key(e,true);this.up=e=>this.key(e,false);this.blur=()=>{this.returnOnFocus=this.returnOnFocus||this.active;this.suspend('focus');};this.focus=()=>{if(this.returnOnFocus){this.returnOnFocus=false;this.onReturn();}};
    target?.addEventListener('keydown',this.down,true);target?.addEventListener('keyup',this.up,true);target?.addEventListener('blur',this.blur);target?.addEventListener('focus',this.focus);
  }
  key(e,down){
    const released=!down&&this.keys.delete(e.code);
    if(!this.active||this.source!=='keyboard')return;
    // A key held during loading must be released and pressed anew. Browser
    // auto-repeat after readiness is not a fresh pilot command.
    if(down&&e.repeat&&!this.keys.has(e.code))return;
    if(e.ctrlKey||e.altKey||e.metaKey||e.target?.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName??'')){this.keys.clear();return;}
    if(!['KeyQ','KeyE','KeyA','KeyD','KeyW','KeyS','KeyZ','KeyX','KeyT','ShiftLeft','ShiftRight','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.code))return;
    e.preventDefault?.();e.stopImmediatePropagation?.();
    if(!down){if(released)this.onKey?.();return;}
    if(e.code==='KeyT'){if(!e.repeat){this.onAction(this.turnWing()?'wing':'wing_low');this.onKey?.();}return;}
    if(this.keys.has(e.code))return;
    this.keys.add(e.code);this.onKey?.();
  }
  // T: onto the wing or back to vertical flight. Too low for the wing nothing changes; the way back is always open.
  get wingReady(){return this.mode==='fixed_wing'||!this.motion||Boolean(this.motion.airborne&&!(this.motion.rise<LEVER.rise_m));}
  turnWing(){
    if(!this.wingReady)return false;
    const wing=this.mode!=='fixed_wing';
    this.setMode(wing?'fixed_wing':'multirotor');this.assist=null;this.braking=!wing;
    // The keys have no lever to leave standing: the wing begins at cruising speed, vertical flight at its hold.
    if(this.source==='keyboard'||this.lifting){this.throttle=wing?LEVER.wing**2:LEVER.hold;this.lever=wing?leverOfSpeed(this.throttle):GRADE.middle;}
    return true;
  }
  // The way to a standstill from the wing, at the speed it has now.
  get brakeWay(){const speed=this.motion?.speed||0;return speed*speed/2/LEVER.brake_mps2;}
  // 이륙 and 착륙 by one press: the lever is moved as a held W or S would, up to a height or down to the deck, while the
  // other hand steers. Any key or push for up and down takes the lever back. A stick on the table has its own lever.
  begin(assist){
    if(!this.active||this.source==='joystick'||this.mode==='fixed_wing')return false;
    this.assist=assist;this.lifting=true;this.byLever=false;return true;
  }
  flyAssist(seconds){
    const now=this.motion??{},up=this.assist==='takeoff';
    if(['KeyW','KeyS','KeyZ','KeyX'].some(code=>this.keys.has(code))||this.lift||(up?now.airborne&&!(now.rise<LEVER.lifted_m):now.airborne===false)){this.assist=null;return false;}
    this.moveLever(up?1:now.tilt>5?0:-1,1,seconds);
    return true;
  }
  // The keys for up and down, turned into the lever for this step.
  leverByKeys(seconds){
    const held=code=>Number(this.keys.has(code)),fine=this.keys.has('ShiftLeft')||this.keys.has('ShiftRight');
    const power=held('KeyW')-held('KeyS');
    this.moveLever(this.mode==='fixed_wing'?power:clamp(power+held('KeyZ')-held('KeyX'),-1,1),fine?LEVER.fine:1,seconds);
  }
  // `up`: from -1 to 1, what a hand asks for: the climb in vertical flight, more or less power on the wing.
  moveLever(up,share,seconds){
    if(this.mode==='fixed_wing'){
      if(up){this.throttle=clamp(Math.sqrt(this.throttle)+up*seconds*LEVER.wing_step*share,LEVER.wing_least,1)**2;this.lever=leverOfSpeed(this.throttle);}
      return;
    }
    const now=this.motion??{};
    if(!now.airborne&&up<=0){this.throttle=this.lever=0;return;}
    let want=(up>0?LEVER.climb_mps:LEVER.descent_mps)*up*share;
    if(want<0&&now.height<LEVER.near_m)want=Math.max(want,-LEVER.land_mps);
    this.throttle=liftLever(want,Number.isFinite(now.climb)?now.climb:0);this.lever=leverOfClimb(want);
  }
  // The flight's own lever for where the hand's stands, one step on.
  gradeLever(seconds){
    const now=this.motion??{},lever=this.lever,seen=Number.isFinite(now.climb)?now.climb:0;
    if(seconds>0){
      this.gaining=(this.gaining??0)+((seen-(this.seen??seen))/seconds-(this.gaining??0))*(1-Math.exp(-seconds/GRADE.lead_smooth_s));
      this.seen=seen;
    }
    const climb=seen+clamp((this.gaining??0)*GRADE.lead_s,-1.5,1.5);
    // Below the height of the wing the flight still takes the lever as power, whatever mode was asked for.
    if(this.mode==='fixed_wing'&&now.airborne&&(now.rise>=LEVER.rise_m||now.tilt>5)){this.beyond=this.trim=0;this.throttle=speedOfLever(lever);return;}
    if(now.kept&&this.throttle>0){
      this.keptAt??=lever;
      const moved=lever-this.keptAt;this.beyond=this.trim=0;
      this.keptThrottle??=this.throttle;
      this.throttle=Math.abs(moved)<GRADE.held?this.keptThrottle:clamp(this.keptThrottle+Math.sign(moved)*GRADE.let_go,.02,1);
      return;
    }
    this.keptAt=this.keptThrottle=null;
    let want=climbOfLever(lever);
    if(now.airborne&&Number.isFinite(now.height))want=Math.max(want,-LEVER.land_mps-GRADE.flare_per_m*Math.max(0,now.height-GRADE.flare_m));
    if(!now.airborne&&want<=0){this.beyond=this.trim=0;this.throttle=LEVER.hold*Math.min(1,lever/(GRADE.middle-GRADE.rest));return;}
    // On the way back from the wing the aircraft brakes by itself, at the height it has.
    if(now.airborne&&now.tilt>5){this.beyond=this.trim=0;this.throttle=LEVER.hold;return;}
    const size=Math.abs(want),band=want>0?GRADE.band_up:GRADE.band_down,amiss=want-climb;
    if(size<=band-(this.beyond?GRADE.back:0)&&Math.abs(amiss)<(this.beyond?GRADE.near:GRADE.far)){
      if(this.beyond)this.throttle=this.beyond>0?GRADE.bare_up:GRADE.bare_down;
      else this.throttle=LEVER.hold+Math.sign(want)*(GRADE.edge+GRADE.width*Math.min(1,size/band));
      this.beyond=this.trim=0;
      return;
    }
    // Which side of the band carries it: the side of the climb asked for, and the other one to be rid of too much of it.
    const side=want*amiss>=0&&want?Math.sign(want):Math.abs(amiss)>GRADE.turn_mps||!this.beyond?Math.sign(amiss):this.beyond;
    if(!this.beyond)this.aim=climb;
    if(this.beyond!==side){this.beyond=side;this.trim=0;}
    this.aim+=clamp(want-this.aim,-GRADE.gather_mps2*seconds,GRADE.gather_mps2*seconds);
    const [at,gain,least,most,trim]=side>0?[GRADE.up,GRADE.up_per_mps,GRADE.up_least,GRADE.up_most,GRADE.trim_up]
      :[GRADE.down,GRADE.down_per_mps,GRADE.down_least,GRADE.down_most,GRADE.trim_down];
    const short=this.aim-climb,asked=at+gain*short+this.trim;
    if(now.airborne&&asked>least&&asked<most)this.trim=clamp(this.trim+trim*short*seconds,-trim*GRADE.trim_s,trim*GRADE.trim_s);
    this.throttle=clamp(asked,least,most);
  }
  setMode(mode){if(!['fixed_wing','multirotor'].includes(mode))throw new Error('Invalid flight mode');this.mode=mode;}
  setSource(source){if(!SOURCES.includes(source))throw new Error('Invalid input source');this.keys.clear();this.assist=null;this.stick={x:0,y:0};this.padState=null;this.yaw=0;this.throttleRate=0;this.lift=0;this.lifting=false;this.byLever=false;this.beyond=this.trim=0;this.sendLook(0,0);this.source=source;this.groundIdleSeconds=0;this.groundIdleActive=false;}
  // A sprung touch stick sets lever travel per second, not an absolute
  // throttle. Releasing it leaves the lever where the pilot put it.
  setThrottleRate(value){this.throttleRate=Number.isFinite(value)?Math.max(-1,Math.min(1,value)):0;}
  setYaw(value){if(Number.isFinite(value))this.yaw=Math.max(-1,Math.min(1,value));}
  // The left hand of the touch sticks does what W and S do: let go, the aircraft holds its height. The lever of the
  // cockpit, dragged, stays where it is left.
  setLift(value){this.lift=Number.isFinite(value)?clamp(value,-1,1):0;if(this.lift){this.lifting=true;this.byLever=false;}}
  setLever(value){
    if(!Number.isFinite(value))return;
    this.lifting=false;this.assist=null;this.byLever=true;this.lever=clamp(value,0,1);this.gradeLever(0);
  }
  // The number the flight takes, as it is.
  setThrottle(value){
    this.lifting=false;this.assist=null;this.byLever=false;
    if(!Number.isFinite(value))return;
    this.throttle=clamp(value,0,1);
    this.lever=this.mode==='fixed_wing'?leverOfSpeed(this.throttle):this.throttle<LEVER.hold?this.throttle/LEVER.hold*GRADE.middle
      :Math.min(1,GRADE.middle+(this.throttle-LEVER.hold)/(GRADE.up_most-LEVER.hold)*(1-GRADE.middle));
  }
  setStick(x,y){if(!Number.isFinite(x)||!Number.isFinite(y))return;const radius=Math.hypot(x,y),amount=Math.pow(Math.max(0,(Math.min(1,radius)-.04)/.96),1.5);this.stick=radius?{x:x/radius*amount,y:y/radius*amount}:{x:0,y:0};}
  // Idle jitter is a ground-only input condition, not a flight deadzone.
  // Require fresh stationary contact and a short stable interval; a deliberate
  // deflection leaves the latch immediately. The server still checks rotor stop,
  // deck contact and gate position before it accepts a ground procedure.
  groundIdle(command,sample,seconds){
    const axes=['roll','pitch','yaw'],near=(throttle,stick)=>
      Number.isFinite(command?.throttle)&&command.throttle>=0&&command.throttle<=throttle&&
      axes.every(k=>Number.isFinite(command?.[k])&&Math.abs(command[k])<=stick);
    const eligible=this.source==='joystick'&&command?.input_source==='joystick'&&sample?.airborne===false&&
      Number.isFinite(sample.speed_mps)&&sample.speed_mps<=.15;
    if(!eligible||!near(this.groundIdleActive ? .015 : .01,this.groundIdleActive ? .035 : .02)){
      this.groundIdleSeconds=0;this.groundIdleActive=false;return command;
    }
    this.groundIdleSeconds=(this.groundIdleSeconds??0)+Math.max(0,Math.min(.1,seconds||0));
    if(this.groundIdleSeconds>=.3)this.groundIdleActive=true;
    if(!this.groundIdleActive)return command;
    this.throttle=this.lever=0;
    return {...command,throttle:0,roll:0,pitch:0,yaw:0};
  }
  // A take-off with a pedal held: the deck does not let the aircraft turn, the controller gives the turn all the rotors can do,
  // and an air taxi stayed on its pad for as long as the pedal was down, whatever the lever said (2026-12-26). The pedal waits
  // until the aircraft has left the deck. Rolling on the deck, with the lever down, it steers as before.
  liftStraight(command,sample){
    return command&&sample?.airborne===false&&command.flight_mode!=='fixed_wing'&&command.throttle>LEVER.idle&&command.yaw?{...command,yaw:0}:command;
  }
  // Where the head switch is pointing -- not how far the view should jump. The
  // jump belongs to whatever is drawing frames; sending one from here, on a
  // tick that fires once every three frames, is what made the view move in
  // steps. Sent while the switch is held and once more when it is let go, so
  // the far end can hold the last word without being told it every frame, and
  // so nothing keeps turning after the switch, the stick or the session is gone.
  sendLook(x,y,zoom=0){
    const held=Boolean(x||y||zoom);
    if(!held&&!this.looking)return;
    this.looking=held;
    this.onLook(x,y,this.profile?.view?.speed??1,zoom);
  }
  // The device the operator tuned, chosen by index when one has been picked and
  // otherwise the first one the browser reports. A gamepad slot can hold a
  // disconnected entry, so a live `connected` is what counts as present.
  pad(){
    const pads=[...(this.getGamepads()??[])].filter(pad=>pad&&pad.connected!==false);
    return selectedPad(pads,this.padIndex,this.padId);
  }
  setProfile(profile){this.profile=profile;this.padState=null;}
  selectPad(index,id=''){this.padIndex=Number.isInteger(index)?index:null;this.padId=id;this.padState=null;this.padPresent=null;}
  // A lever may have been pushed to the stop during setup. Keep the previous
  // output until the hand meets or crosses it. Ignore button edges left over from setup.
  finishTuning(){
    this.padState=null;this.ignoreHeld=true;this.pickup={last:null};
  }
  readThrottle(value){
    if(this.pickup){
      const last=this.pickup.last;
      this.pickup.last=value;
      if(Math.abs(value-this.lever)>.01&&(last===null||(value-this.lever)*(last-this.lever)>0))return;
      this.pickup=null;
    }
    this.lever=clamp(value,0,1);
  }
  start(){this.keys.clear();this.throttleRate=0;this.active=true;}
  suspend(reason='user'){this.keys.clear();this.stick={x:0,y:0};this.padState=this.padState?{down:this.padState.down}:null;this.yaw=0;this.throttleRate=0;this.lift=0;this.sendLook(0,0);this.active=false;this.groundIdleSeconds=0;this.groundIdleActive=false;this.onSuspend(reason);}
  // One reading of the stick, turned into the same four numbers the keyboard
  // and the screen produce. Buttons act here rather than in the panel because
  // a mode change has to be in the command that leaves on this tick.
  readJoystick(dt,flight=true){
    const pad=this.pad();
    if(!pad){
      // Never found and gone missing are different sentences. Saying a cable
      // came out when it was never in sends the operator to the wrong place --
      // and opening the dashboard from another PC is exactly where that lands.
      if(this.padPresent!==false){const had=this.padPresent===true;this.padPresent=false;this.onAction(had?'device_lost':'device_absent');}
      // Attitude goes neutral so a vanished stick cannot keep commanding a
      // turn; throttle is retained, as releasing the keys does. The view is let
      // go for the same reason: a switch unplugged mid-push would otherwise
      // leave the camera turning with nothing left to stop it.
      if(this.padId)this.finishTuning();
      this.padState=null;this.sendLook(0,0);return {roll:0,pitch:0,yaw:0,precision:1};
    }
    // A stick that turns up carries its own tuning. Without this the input kept
    // the profile it was built with -- the unnamed default -- and the saved one
    // only arrived if the operator opened the window and pressed 저장 again.
    if(this.padPresent!==true||(pad.id&&pad.id!==this.profile?.deviceId)){
      this.padPresent=true;this.padState=null;
      // The name is written back so this cannot re-fire every tick when a
      // stored profile carries a different one.
      if(pad.id&&pad.id!==this.profile?.deviceId){this.profile=loadProfile(pad.id,this.storage);this.profile.deviceId=pad.id;}
      this.onAction('device_found');
    }
    // The filter needs to know how long it has been: the send tick is nominally
    // 50 ms but a busy frame stretches it, and a fixed step would then steady the
    // stick by a different amount each time.
    const reading=mapPad(pad,this.profile,this.padState,dt||1/20);this.padState=reading;
    const pressed=this.ignoreHeld?[]:reading.pressed;
    this.ignoreHeld=false;
    for(const action of pressed){
      if(!flight&&action.startsWith('mode_'))continue;
      if(action==='mode_multirotor')this.setMode('multirotor');
      else if(action==='mode_fixed_wing')this.setMode('fixed_wing');
      else if(action==='mode_toggle')this.setMode(this.mode==='multirotor'?'fixed_wing':'multirotor');
      else this.onAction(action);
    }
    if(flight&&this.active){
      if(Number.isFinite(pad.axes?.[this.profile.axes?.throttle?.axis]))this.readThrottle(reading.axes.throttle);
      else this.pickup={last:null};
    }
    const vx=Math.max(-1,Math.min(1,reading.view.x+Number(reading.held.has('view_right'))-Number(reading.held.has('view_left'))));
    const vy=Math.max(-1,Math.min(1,reading.view.y+Number(reading.held.has('view_down'))-Number(reading.held.has('view_up'))));
    const zoom=(reading.held.has('view_zoom_in')?-1:0)+(reading.held.has('view_zoom_out')?1:0);
    this.sendLook(vx,vy,zoom);
    return {roll:reading.axes.roll,pitch:reading.axes.pitch,yaw:reading.axes.yaw,
      precision:reading.held.has('precision')?0.25:1};
  }
  update(seconds){
    const dt=Number.isFinite(seconds)?Math.max(0,Math.min(.1,seconds)):0;
    if(!this.active){if(this.source==='joystick'&&!globalThis.document?.hidden)this.readJoystick(dt,false);return null;}
    if(this.source==='joystick'){
      const {roll,pitch,yaw,precision}=this.readJoystick(dt);
      if(!this.active)return null; // A pause button can suspend inside this reading.
      this.gradeLever(dt);
      const command={throttle:this.throttle,roll:roll*precision,pitch:pitch*precision,yaw:yaw*precision,flight_mode:this.mode,input_source:'joystick'};
      this.onChange(command);return command;
    }
    if(this.braking&&(this.mode==='fixed_wing'||!(this.motion?.speed>=LEVER.slowed_mps)))this.braking=false;
    if(this.assist&&this.flyAssist(dt)){/* the lever is moved for the hand */}
    else if(this.source==='keyboard')this.leverByKeys(dt);
    else if(this.source==='screen'&&this.lifting)this.moveLever(this.lift,1,dt);
    else if(this.source==='screen'&&this.byLever)this.gradeLever(dt);
    else if(this.source==='screen'&&this.throttleRate)this.setThrottle(this.throttle+dt*.35*this.throttleRate);
    const x=this.source==='keyboard'?Number(this.keys.has('ArrowRight'))-Number(this.keys.has('ArrowLeft')):(this.stick?.x??0);
    // On the wing Z and X climb and descend as the arrows do; in vertical flight they are the lever's.
    const pull=this.mode==='fixed_wing'?Number(this.keys.has('KeyZ'))-Number(this.keys.has('KeyX')):0;
    const y=this.source==='keyboard'?clamp(Number(this.keys.has('ArrowDown'))-Number(this.keys.has('ArrowUp'))+pull,-1,1):(this.stick?.y??0);
    const turn=code=>Number(this.keys.has(code));
    const precision=(this.keys.has('ShiftLeft')||this.keys.has('ShiftRight')) ? 0.25 : 1;
    const command={throttle:this.throttle,roll:x*precision,pitch:y*precision,yaw:this.source==='keyboard'?clamp(turn('KeyE')+turn('KeyD')-turn('KeyQ')-turn('KeyA'),-1,1)*precision:(this.yaw??0),flight_mode:this.mode,input_source:this.source};this.onChange(command);return command;
  }
  destroy(){this.suspend();this.target?.removeEventListener('keydown',this.down,true);this.target?.removeEventListener('keyup',this.up,true);this.target?.removeEventListener('blur',this.blur);this.target?.removeEventListener('focus',this.focus);}
}
