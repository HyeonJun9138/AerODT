import test from 'node:test';import assert from 'node:assert/strict';
import {climbOfLever,flightState,GRADE,LEVER,leverOfClimb,liftLever,ManualFlightInput} from '../../../solutions/aam/integrated_operations/ui/cockpit/manual_flight_input.js';
const key=(m,code,down=true,extra={})=>m.key({code,preventDefault(){},...extra},down);
test('loading keys and their repeat events cannot become first flight commands',()=>{
 const m=new ManualFlightInput({target:null});
 for(const code of ['KeyW','KeyZ','ArrowUp','KeyQ'])key(m,code);
 assert.equal(m.update(.1),null);m.start();
 for(const code of ['KeyW','KeyZ','ArrowUp','KeyQ'])key(m,code,true,{repeat:true});
 const neutral=m.update(.1);
 assert.equal(neutral.throttle,0);assert.equal(neutral.pitch,0);assert.equal(neutral.yaw,0);assert.equal(neutral.flight_mode,'multirotor');
 key(m,'KeyW',false);key(m,'KeyW');assert.ok(m.update(.1).throttle>0);
});

test('a screen lever changes power with time, then holds it through release and suspension',()=>{
 const m=new ManualFlightInput({target:null});m.start();m.setSource('screen');m.setThrottle(.4);
 m.setThrottleRate(.7);m.setYaw(-.4);m.setStick(.5,-.4);
 const c=m.update(.1);assert.ok(c.throttle>.4&&c.throttle<.5);assert.equal(c.yaw,-.4);
 assert.ok(c.pitch<0&&c.roll>0);assert.equal(c.input_source,'screen');
 m.setThrottleRate(0);assert.equal(m.update(.1).throttle,c.throttle);
 m.setThrottleRate(-1);m.suspend();m.start();const after=m.update(.1);
 assert.equal(after.throttle,c.throttle);assert.equal(after.yaw,0);assert.equal(after.roll,0);
 m.setThrottleRate(-1);m.setSource('keyboard');m.setSource('screen');
 assert.equal(m.update(.1).throttle,c.throttle);
 m.setThrottleRate(1);m.setThrottle(.999);assert.equal(m.update(1).throttle,1);
 m.destroy();
});

test('stationary joystick idle settles to exact zero, survives jitter and releases for real input',()=>{
 const m=new ManualFlightInput({target:null});m.setSource('joystick');
 const sample={airborne:false,speed_mps:0},c={throttle:.007,roll:.014,pitch:-.012,yaw:.018,input_source:'joystick',flight_mode:'multirotor'};
 for(let i=0;i<5;i++)assert.equal(m.groundIdle(c,sample,.05),c,'not a one-frame neutral decision');
 const zero=m.groundIdle(c,sample,.05);for(const k of ['throttle','roll','pitch','yaw'])assert.equal(zero[k],0);
 assert.equal(m.groundIdle({...c,roll:.027},sample,.05).roll,0,'hysteresis keeps settled noise neutral');
 for(const k of ['throttle','roll','pitch','yaw']){
  const intended={...c,[k]:.1};assert.equal(m.groundIdle(intended,sample,.05),intended,'deliberate input passes immediately');
  assert.equal(m.groundIdle(c,sample,.05),c,'must settle again after a real deflection');
 }
 m.destroy();
});
test('a pedal held at the take-off waits until the aircraft has left the deck',()=>{
 const m=new ManualFlightInput({target:null}),c={throttle:.136,roll:.1,pitch:0,yaw:-.6,input_source:'keyboard',flight_mode:'multirotor'};
 assert.deepEqual(m.liftStraight(c,{airborne:false}),{...c,yaw:0},'the lever is up and the wheels still stand on the deck');
 assert.equal(m.liftStraight(c,{airborne:true}),c,'in the air the pedal turns the nose');
 for(const rolls of [{...c,throttle:0},{...c,throttle:LEVER.idle}])assert.equal(m.liftStraight(rolls,{airborne:false}),rolls,'rolling on the deck it steers');
 assert.equal(m.liftStraight(c,null),c);assert.equal(m.liftStraight(null,{airborne:false}),null);
 m.destroy();
});

test('idle conditioning never swallows flight, moving, stale or non-joystick commands',()=>{
 const m=new ManualFlightInput({target:null});m.setSource('joystick');
 const c={throttle:.005,roll:.01,pitch:-.01,yaw:.01,input_source:'joystick'};
 for(const sample of [null,{airborne:true,speed_mps:0},{airborne:false,speed_mps:.2},{airborne:false}])
  for(let i=0;i<12;i++)assert.equal(m.groundIdle(c,sample,.05),c);
 const sample={airborne:false,speed_mps:0};
 for(const source of ['keyboard','screen']){m.setSource(source);for(let i=0;i<12;i++)assert.equal(m.groundIdle({...c,input_source:source},sample,.05).throttle,.005);}
 m.setSource('joystick');for(let i=0;i<6;i++)m.groundIdle(c,sample,.05);
 m.suspend();assert.equal(m.groundIdle(c,sample,.05),c,'pause clears the idle latch');m.destroy();
});
test('Shift provides precision control; centre jitter is neutral',()=>{const m=new ManualFlightInput({target:null});m.start();key(m,'ShiftLeft');key(m,'ArrowRight');key(m,'KeyQ');const c=m.update(.05);assert.equal(c.roll,.25);assert.equal(c.yaw,-.25);assert.equal(c.throttle,0,'on the ground nothing is asked of the rotors');key(m,'ShiftLeft',false);assert.equal(m.update(.05).roll,1);m.setSource('screen');m.setStick(.01,.02);assert.equal(m.update(.05).roll,0);});
// In the air at a height, climbing at `climb`.
const flying=(m,climb=0,more={})=>{m.motion={airborne:true,tilt:0,climb,rise:60,height:NaN,...more};return m;};
test('in vertical flight W, S, Z and X climb and descend, and a key let go holds the height',()=>{
 const m=new ManualFlightInput({target:null});m.start();
 assert.equal(m.update(.05).throttle,0,'on the ground the rotors idle until somebody asks for a climb');
 key(m,'KeyW');assert.ok(m.update(.05).throttle>LEVER.hold,'W lifts it off');
 flying(m);const up=m.update(.05).throttle;assert.ok(up>.2,'a real climb, beyond the assisted band');
 flying(m,4);assert.ok(m.update(.05).throttle<up,'and less power once it climbs as asked');
 key(m,'KeyW',false);flying(m,3);assert.ok(m.update(.05).throttle<LEVER.hold,'let go, the climb is stopped');
 flying(m,.3);assert.equal(m.update(.05).throttle,LEVER.hold,'and then the lever stands at its hold');
 key(m,'KeyZ');assert.equal(m.update(.05).flight_mode,'multirotor','Z climbs, it changes nothing about how the aircraft flies');
 assert.ok(m.throttle>LEVER.hold);key(m,'KeyZ',false);
 for(const code of ['KeyS','KeyX']){key(m,code);flying(m);assert.ok(m.update(.05).throttle<LEVER.hold,code);key(m,code,false);}
 key(m,'KeyS');flying(m,0,{height:3});assert.equal(m.update(.05).throttle,.07,'near the deck it sinks at walking pace');
 flying(m,0,{airborne:false});assert.equal(m.update(.05).throttle,0,'on the deck the rotors idle');
});
test('the lever by keys stays where the aircraft can be flown from',()=>{
 for(let climb=-12;climb<=12;climb+=.5)for(const want of [LEVER.climb_mps,-LEVER.descent_mps,0,1,-LEVER.land_mps]){
  const lever=liftLever(want,climb);assert.ok(lever>=.048&&lever<=.26,`${want} at ${climb}: ${lever}`);}
 assert.equal(liftLever(0,0),LEVER.hold);
});
test('T goes onto the wing from a height, back at any time, and W and S then set a speed that stays',()=>{
 const asked=[],m=new ManualFlightInput({target:null,onAction:action=>asked.push(action)});m.start();
 flying(m,0,{rise:LEVER.rise_m-1});key(m,'KeyT');
 assert.equal(m.update(.05).flight_mode,'multirotor','too low');assert.deepEqual(asked,['wing_low']);
 flying(m);key(m,'KeyT');assert.equal(m.update(.05).flight_mode,'fixed_wing');assert.equal(m.throttle,LEVER.wing**2);
 key(m,'KeyW');for(let i=0;i<20;i++)m.update(.05);const fast=m.throttle;assert.ok(fast>LEVER.wing**2);
 key(m,'KeyW',false);assert.equal(m.update(.05).throttle,fast,'the speed stays');
 key(m,'KeyS');for(let i=0;i<4000;i++)m.update(.05);assert.equal(m.throttle,LEVER.wing_least**2,'never below what the wing carries');key(m,'KeyS',false);
 key(m,'KeyZ');assert.equal(m.update(.05).pitch,1,'Z climbs on the wing as the hand that pulls');key(m,'KeyZ',false);
 flying(m,0,{rise:2});key(m,'KeyT');assert.equal(m.update(.05).flight_mode,'multirotor','the way back is open at any height');assert.equal(m.throttle,LEVER.hold);
 assert.deepEqual([flightState('multirotor',0),flightState('fixed_wing',40),flightState('fixed_wing',90),flightState('multirotor',40)],
  ['vertical','transition','cruise','transition']);
});
test('arrows, opposite keys and circular screen stick remain bounded',()=>{const m=new ManualFlightInput({target:null});m.start();key(m,'ArrowLeft');assert.equal(m.update(0).roll,-1);key(m,'ArrowRight');assert.equal(m.update(0).roll,0);m.setSource('screen');m.setStick(3,4);const c=m.update(0);assert.equal(c.roll,.6);assert.equal(c.pitch,.8);m.setThrottle(9);assert.equal(m.throttle,1);});
test('blur suspends, restart clears keys, editable fields do not capture flight input',()=>{let stopped=0;const m=new ManualFlightInput({target:null,onSuspend:()=>stopped++});m.start();key(m,'KeyW');m.blur();assert.equal(m.update(.1),null);assert.equal(stopped,1);m.start();assert.equal(m.update(.1).throttle,0);key(m,'KeyW',true,{target:{tagName:'INPUT'}});assert.equal(m.update(.1).throttle,0);key(m,'ArrowLeft');key(m,'KeyW',true,{ctrlKey:true});assert.equal(m.update(0).roll,0);});

test('A, D and Q, E turn left and right without changing flight mode',()=>{{const m=new ManualFlightInput({target:null});m.start();key(m,'KeyA');assert.equal(m.update(.1).yaw,-1);key(m,'KeyQ');assert.equal(m.update(.1).yaw,-1,'both at once turn no faster');key(m,'KeyD');assert.equal(m.update(.1).yaw,-1);key(m,'KeyQ',false);assert.equal(m.update(.1).yaw,0);}const m=new ManualFlightInput({target:null});m.start();key(m,'KeyQ');assert.equal(m.update(.1).yaw,-1);assert.equal(m.mode,'multirotor');key(m,'KeyE');assert.equal(m.update(.1).yaw,0);key(m,'KeyQ',false);assert.equal(m.update(.1).yaw,1);key(m,'KeyE',false);assert.equal(m.update(.1).yaw,0);});

test('temporary blur clears held keys and requests resume once on focus return',()=>{let resumed=0;const m=new ManualFlightInput({target:null,onReturn:()=>resumed++});m.start();key(m,'ArrowUp');m.blur();m.blur();assert.equal(m.keys.size,0);assert.equal(m.active,false);m.focus();m.focus();assert.equal(resumed,1);assert.equal(m.active,false);});
test('the touch sticks climb and hold as the keys do, and the lever of the cockpit stays where it is left',()=>{
  const m=new ManualFlightInput({target:null});m.start();m.setSource('screen');
  m.motion={airborne:false,height:0,rise:0,climb:0};m.setLift(0);assert.equal(m.update(.05).throttle,0);
  m.setLift(1);const climbing=m.update(.05).throttle;assert.ok(climbing>LEVER.hold);
  m.motion={airborne:true,height:40,rise:40,climb:LEVER.climb_mps/2};m.setLift(.5);const slower=m.update(.05).throttle;m.setLift(1);
  assert.ok(m.update(.05).throttle>slower,'half a push climbs slower');m.motion.climb=0;
  m.setLift(0);assert.equal(m.update(.05).throttle,LEVER.hold,'let go, it holds its height');
  m.setLift(-1);assert.ok(m.update(.05).throttle<LEVER.hold);
  // On the wing the same hand is the power, and what it left stays.
  m.setMode('fixed_wing');m.setThrottle(.25);m.setLift(1);const more=m.update(.5).throttle;assert.ok(more>.25);
  m.setLift(0);assert.equal(m.update(.5).throttle,more);
  // The lever of the cockpit, dragged.
  m.setMode('multirotor');m.setThrottle(.3);assert.equal(m.update(.05).throttle,.3);assert.equal(m.update(.05).throttle,.3);
  m.setLever(.5);assert.equal(m.update(.05).throttle,LEVER.hold,'in the middle it holds the height');assert.equal(m.lever,.5);
  m.setLever(.6);assert.ok(m.update(.05).throttle>LEVER.hold);assert.equal(m.lever,.6,'and stays where it is left');
  m.setLift(-1);m.update(.05);assert.ok(m.lever<.5,'a hand on the sticks has it back');
});
// The aircraft follows its lever as measured: a steady climb inside the band, and only thrust outside it.
function stick(lever,motion={}){
  const device={index:0,id:'s',connected:true,axes:[0,0,0,0],buttons:[]},m=new ManualFlightInput({target:null,getGamepads:()=>[device]});
  m.setSource('joystick');m.start();m.motion={airborne:true,climb:0,rise:60,height:NaN,tilt:0,speed:0,...motion};
  m.push=value=>{device.axes[3]=1-2*(value*(1-2*.04)+.04);m.padState=null;return m;};
  return m.push(lever);
}
test('every part of the lever is worth the same climb, the height is held in the middle',()=>{
  const steps=[];for(let at=.54;at<1.001;at+=.02)steps.push(climbOfLever(at)-climbOfLever(at-.02));
  assert.ok(Math.max(...steps)-Math.min(...steps)<1e-9);
  assert.equal(climbOfLever(1),GRADE.climb_mps);assert.equal(climbOfLever(0),-GRADE.climb_mps);assert.equal(climbOfLever(.515),0);
  for(const climb of [-4,-1.3,0,.4,2.5,4])assert.ok(Math.abs(climbOfLever(leverOfClimb(climb))-climb)<1e-9);
  assert.equal(stick(.5).update(.05).throttle,LEVER.hold);
  const slow=stick(.56).update(.05).throttle,down=stick(.44).update(.05).throttle;
  assert.ok(slow>LEVER.hold&&slow<=.13,'a slow climb is the flight\'s own');assert.ok(down<LEVER.hold&&down>=.07);
});
test('beyond the band the lever gives the thrust that is missing, and takes it back before the climb is reached',()=>{
  const settle=(m,climb)=>{m.motion={...m.motion,climb};let c;for(let i=0;i<40;i++)c=m.update(.05);return c.throttle;};
  const up=stick(1),missing=settle(up,0),there=settle(up,3.9);
  assert.ok(missing>there&&missing<=GRADE.up_most&&there>=GRADE.up_least);
  assert.ok(settle(up.push(.5),4)<.07,'let go at full climb it brakes');
  assert.equal(settle(up,0),LEVER.hold,'and then holds');
  const descent=stick(0);for(const climb of [0,-2,-4,-6]){const lever=settle(descent,climb);assert.ok(lever>0,'never the motor cutoff in the air');}
  const early=stick(1);early.motion.climb=0;for(let climb=0;climb<3.2;climb+=.1){early.motion={...early.motion,climb};early.update(.05);}
  assert.ok(early.throttle<settle(stick(1),3.2),'a climb that is still growing gets less');
});
test('the lever on the deck, close over it, on the wing and under a hold',()=>{
  const deck=[0,.1,.25,.4,.48].map(at=>stick(at,{airborne:false,rise:0}).update(.05).throttle);
  assert.equal(deck[0],0);assert.ok(deck.every((v,i)=>!i||v>deck[i-1])&&deck.at(-1)<=LEVER.idle,'the rotors run up evenly and it stays down');
  assert.ok(stick(.56,{airborne:false,rise:0}).update(.05).throttle>LEVER.idle,'past the middle it lifts off');
  assert.equal(stick(0,{height:2}).update(.05).throttle,.07,'over a deck it sinks at walking pace');
  const wing=[0,.5,1].map(at=>{const m=stick(at);m.setMode('fixed_wing');return Math.sqrt(m.update(.05).throttle);});
  assert.ok(Math.abs(wing[0]-LEVER.wing_least)<1e-9&&Math.abs(wing[2]-1)<1e-9&&Math.abs(wing[1]-(wing[0]+wing[2])/2)<.001,'the speed is even too');
  const low=stick(.5,{airborne:false,rise:0});low.setMode('fixed_wing');assert.ok(low.update(.05).throttle<=LEVER.idle,'on the deck the wing is not power');
  const held=stick(.5);const kept=held.update(.05).throttle;held.motion={...held.motion,kept:true};
  assert.equal(held.push(.51).update(.05).throttle,kept,'a hold is not let go by a trembling hand');
  for(const at of [.6,.4])assert.ok(Math.abs(held.push(at).update(.05).throttle-kept)>.06,'and is by a hand that moves it');
});
