import test from 'node:test';import assert from 'node:assert/strict';
import {pageDocument} from './page_dom.mjs';
import {LEVER} from '../../../solutions/aam/integrated_operations/ui/cockpit/manual_flight_input.js';
import {ManualFlightPanel} from '../../../solutions/aam/integrated_operations/ui/cockpit/manual_flight_panel.js';
const read=(p,name)=>p.root.querySelector(name)?.textContent??'';
const button=(p,name)=>p.root.querySelectorAll('button').find(node=>node.textContent.includes(name)||node.getAttribute('aria-label')===name);
const FLYING={time_s:1,airborne:true,speed_mps:20,heading_deg:90.4,battery_pct:71.6,position:{altitude_m:140}};

test('the pilot flies through the panel, and the strip goes with the flight',()=>{
  const sent=[],document=pageDocument(),panel=new ManualFlightPanel({document,target:null,onCommand:c=>sent.push(c)});
  panel.open();panel.input.setSource('screen');panel.input.setThrottle(.4);panel.tick(.02);
  assert.equal(sent[0].throttle,.4);assert.ok(document.querySelector('#manual-strip'));
  panel.close();assert.equal(panel.tick(.02),null);assert.equal(document.querySelector('#manual-strip'),null);panel.destroy();
});
test('the circles on the screen soften a push and let go completely',()=>{
  const p=new ManualFlightPanel({document:pageDocument(),target:null});p.open();p.setSource('screen');
  p.input.setStick(.5,.5);const pushed=p.tick(.05);assert.ok(pushed.roll>0&&pushed.roll<.5);
  p.releaseStick();const free=p.tick(.05);assert.ok(!free.roll&&!free.pitch);p.destroy();
});

test('a finger release publishes both axes immediately and does not flood the socket with moves',()=>{
  const document=pageDocument();
  const target={navigator:{maxTouchPoints:5},addEventListener(){},removeEventListener(){}};
  const p=new ManualFlightPanel({document,target});
  p.open();p.setStatus('active','조작 중');
  const commands=[];
  p.input.onKey=()=>commands.push(p.tick(.01));
  const stick=p.touch;
  stick.onChange({lx:.4,ly:0,rx:.4,ry:.2});
  assert.equal(commands.length,1);
  for(let i=0;i<30;i++)stick.onChange({lx:.4,ly:0,rx:.45+i*.01,ry:.2});
  assert.equal(commands.length,1);
  stick.onChange({lx:.4,ly:0,rx:0,ry:0});
  assert.equal(commands.length,2);assert.equal(commands[1].yaw,.4);
  assert.ok(!commands[1].roll&&!commands[1].pitch);
  stick.onChange(null);assert.equal(commands.length,3);assert.equal(commands[2].yaw,0);
  stick.onChange({lx:.4,ly:0,rx:.4,ry:.2});
  stick.confirm=()=>false;
  const stale=p.tick(.75);
  assert.ok(!stale.yaw&&!stale.roll&&!stale.pitch);
  p.destroy();
});

test('a touch pilot can move both sticks, lose authority and switch back without replaying a drag',()=>{
  const document=pageDocument();
  const target={navigator:{maxTouchPoints:5},addEventListener(){},removeEventListener(){}};
  const p=new ManualFlightPanel({document,target});
  p.open();
  assert.equal(p.input.source,'screen');
  assert.equal(p.touchHost.hidden,true);
  p.setStatus('active','조작 중');
  p.input.motion={airborne:true,height:60,rise:60,climb:0};
  p.tick(.05);
  const push=()=>p.touch.pads.forEach(({disc},i)=>{
    disc.getBoundingClientRect=()=>({top:0,left:0,width:100,height:100});
    disc.setPointerCapture=()=>{};
    disc.onpointerdown({pointerId:i+1,button:0,clientX:69,clientY:28,preventDefault(){},stopPropagation(){}});
  });
  push();
  const flying=p.tick(.05);
  assert.ok(flying.throttle>0&&flying.roll>0&&flying.pitch<0&&flying.yaw>0);
  const locked=p.tick(.05,true);
  assert.equal(p.touchHost.hidden,true);
  assert.equal(locked.throttle,LEVER.hold,'let go, the aircraft holds its height');assert.ok(flying.throttle>LEVER.hold);
  assert.ok(!locked.yaw&&!locked.pitch&&!locked.roll);
  push();
  assert.equal(p.tick(.05).throttle,LEVER.hold,'a push made while the sticks were away does nothing');
  push();
  p.setSource('keyboard');
  assert.equal(p.input.source,'keyboard');
  assert.equal(p.touchHost.hidden,true);
  p.setSource('screen');
  assert.equal(p.tick(.05).yaw,0);
  push();
  p.setStatus('held','대기');
  assert.equal(p.touchHost.hidden,true);
  assert.equal(p.input.throttleRate,0);
  p.destroy();
  assert.equal(document.body.querySelector('.manual-touch'),null);
});

test('one button pauses and goes on, and the word over the strip says why nothing answers',()=>{
  const resumed=[],p=new ManualFlightPanel({document:pageDocument(),target:null,onResume:()=>resumed.push(1)});
  p.open();assert.match(p.strip.root.textContent,/비행 준비 중/);
  p.setStatus('active');p.way={name:'여의도',metres:11240,bearing:285.4};p.read({...FLYING,airborne:false});p.paint();
  assert.match(p.strip.root.textContent,/여의도 11\.2 km, 방향 285°/);
  const pause=()=>button(p,'일시정지')??button(p,'재생');
  pause().click();assert.equal(p.state,'held');assert.match(p.strip.root.textContent,/일시정지/);
  pause().click();assert.deepEqual(resumed,[1]);
  // A connection that has ended cannot be taken up again from here.
  p.setStatus('closed','연결 종료');assert.equal(pause()?.closest?.('[hidden]')===undefined,false);
  p.destroy();
});

test('the strip of a flight by hand: figures, the next step, and nothing about the device it is flown with',()=>{
  const p=new ManualFlightPanel({document:pageDocument(),target:null,groundAt:()=>40});
  p.open();p.setStatus('active');p.read(FLYING);p.paint();
  const text=()=>p.strip.root.textContent;
  for(const words of ['고도100m','속도72km/h','방향90°','배터리72%'])assert.ok(text().replace(/ /g,'').includes(words),words+' in '+text());
  assert.doesNotMatch(text(),/키보드|조이스틱|멀티로터|고정익/);
  const wing=()=>p.strip.button(p.strip.button('next').textContent.startsWith('착륙')&&p.input.mode!=='fixed_wing'?'step0':'next');
  p.input.motion={airborne:true,tilt:0,climb:0,rise:4};p.paint();
  assert.equal(wing().textContent.startsWith('순항 전환'),true);assert.equal(wing().getAttribute('aria-disabled')??String(wing().disabled),'true');
  assert.match(wing().title,/고도 15 m부터/);
  p.input.motion={airborne:true,tilt:0,climb:0,rise:40};p.paint();wing().click();
  assert.equal(p.input.mode,'fixed_wing');assert.match(wing().textContent,/^착륙 전환/);
  p.destroy();
});

test('one way out: a flight of its own ends, an aircraft of the day goes back to its automatic flight, and not before it may',()=>{
  const left=[],p=new ManualFlightPanel({document:pageDocument(),target:null,onExit:()=>left.push(1)});
  p.open();const out=()=>p.strip.endNode;
  assert.equal(out().textContent,'비행 종료');
  p.day=true;p.paint();assert.equal(out().textContent,'자동 비행으로');
  p.allowExit(false);assert.equal(out().textContent,'착륙 후 종료');out().click();assert.deepEqual(left,[],'landed first');
  assert.match(out().title,/이동 허가 전 이륙/);
  p.allowExit(true);out().click();assert.deepEqual(left,[1]);
  p.destroy();
});

test('what a flight by hand came to is counted from the pictures of it',()=>{
  const p=new ManualFlightPanel({document:pageDocument(),target:null});p.open();
  p.read({...FLYING,time_s:-1,airborne:false,speed_mps:0});p.read({...FLYING,time_s:0,airborne:false,speed_mps:0}); // standing before it is no flight time
  for(const time_s of [1,2,3])p.read({...FLYING,time_s});
  p.read({...FLYING,time_s:4,airborne:false,speed_mps:0});
  assert.deepEqual([p.flown.seconds,p.flown.metres],[4,60]);
  // A page that stood still for a while: the time and the way of it belong to the flight.
  const at=(time_s,latitude)=>p.read({...FLYING,time_s,speed_mps:5,position:{longitude:127.1,latitude,altitude_m:140}});
  at(5,37.5);const {seconds,metres}=p.flown;at(35,37.51);
  assert.equal(p.flown.seconds-seconds,30);assert.equal(Math.round((p.flown.metres-metres)/10),111);p.destroy();
});

test('the steps are those of a flight room: 이륙, 순항 전환, 착륙 전환, 착륙, and Space presses the blue one',()=>{
  const p=new ManualFlightPanel({document:pageDocument(),target:null}),next=()=>p.strip.button('next').textContent;
  p.open();p.setStatus('active');
  const at=(sample,motion)=>{p.read({...FLYING,...sample});p.input.motion={tilt:0,climb:0,rise:0,height:0,...motion};p.tick(.05);};
  at({airborne:false,speed_mps:0},{airborne:false});assert.match(next(),/^이륙/);
  p.pressNext();assert.equal(p.input.assist,'takeoff');assert.ok(p.tick(.05).throttle>LEVER.hold,'the lever goes up by itself');
  at({},{airborne:true,rise:10});assert.match(p.strip.root.textContent,/이륙 중/);
  at({},{airborne:true,rise:LEVER.lifted_m+1});at({},{airborne:true,rise:LEVER.lifted_m+1});
  assert.equal(p.input.assist,null);assert.equal(p.tick(.05).throttle,LEVER.hold,'and stops at the height');assert.match(next(),/^순항 전환/);assert.match(p.strip.button('step0').textContent,/^착륙/);
  p.begin('landing');p.tick(.05);assert.match(next(),/^착륙(?! 전환)/,'on its way down Space does not turn it to the wing');p.input.assist=null;p.tick(.05);
  p.turnWing();assert.match(next(),/^착륙 전환/);assert.equal(p.strip.button('step0').hidden,true);
  // On the wing the change back is said as far ahead as the aircraft needs to stop: 60 m/s, 2 km.
  p.way={name:'여의도',metres:2600,bearing:270};at({},{airborne:true,rise:60,speed:60,tilt:90});assert.match(p.strip.root.textContent,/방향 270°/);
  p.way.metres=2100;p.tick(.05);assert.match(p.strip.root.textContent,/여의도 2\.1 km, 착륙 전환/);
  p.pressNext();assert.equal(p.input.mode,'multirotor');
  at({},{airborne:true,rise:60,speed:50});assert.match(p.strip.root.textContent,/착륙 전환 중/);p.pressNext();assert.equal(p.input.assist,null,'not before it has slowed down');
  at({},{airborne:true,rise:60,speed:1});assert.match(next(),/^착륙/,'been on the wing: down is the next');
  p.pressNext();assert.equal(p.input.assist,'landing');assert.ok(p.tick(.05).throttle<LEVER.hold);
  p.input.keys.add('KeyW');assert.ok(p.tick(.05).throttle>LEVER.hold,'a hand on the lever has it back');assert.equal(p.input.assist,null);
  p.destroy();
});
test('down and still, the strip says what the flight came to and offers it again',()=>{
  const asked=[],p=new ManualFlightPanel({document:pageDocument(),target:null,onAgain:()=>asked.push('again'),onRecords:()=>asked.push('records')});
  p.open();p.setStatus('active');p.way={name:'여의도',metres:4,bearing:0};
  for(let t=1;t<30;t++)p.read({...FLYING,time_s:t});
  assert.equal(p.result,null);
  for(let t=30;t<34;t++)p.read({...FLYING,time_s:t,airborne:false,speed_mps:0});
  const seconds=p.flown.seconds;p.read({...FLYING,time_s:34,airborne:false,speed_mps:0});assert.equal(p.flown.seconds,seconds,'the record says the time the strip says');
  const text=p.strip.root.textContent;assert.match(text,/착륙 완료, 여의도/);assert.match(text,/비행 시간/);assert.match(text,/남은 배터리/);
  p.pressNext();button(p,'비행 기록').click();assert.deepEqual(asked,['again','records']);
  button(p,'이어서 이륙').click();assert.equal(p.input.assist,'takeoff');assert.equal(p.result,null);
  // An aircraft of the day goes on with its procedure: no result there.
  p.day=true;for(let t=40;t<60;t++)p.read({...FLYING,time_s:t,airborne:t<50,speed_mps:t<50?20:0});assert.equal(p.result,null);
  p.destroy();
});
