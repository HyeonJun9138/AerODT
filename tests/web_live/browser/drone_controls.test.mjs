import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FlightKeyboard, fineKey, flightAxes, interpolateFlight, movementKey, onboardAttitude} from '../../../solutions/aam/flight_simulation/ui/drone_controls.js';

test('wind and rotor clearance use the pose time across fast replay reports', () => {
  const frame = (time_s, east, clearance) => ({time_s, heading_deg:0, vdt:{
    wind:{ned_mps:[-5,east,0]}, drives:[{hub_agl_m:clearance,radius_m:.2,thrust_n:40,ground_gain:1.03}]}});
  const a=frame(7,-1,.8), b=frame(7.32,1,.4);
  const pose=interpolateFlight(a,b,.5);
  assert.equal(pose.time_s,7.16);
  assert.equal(pose.vdt.wind.from_deg,0);
  assert.equal(pose.vdt.wind.speed_mps,5);
  assert.ok(Math.abs(pose.vdt.drives[0].hub_agl_m-.6)<1e-8);
  assert.deepEqual(b.vdt.wind.ned_mps,[-5,1,0]);
  assert.equal(b.vdt.drives[0].hub_agl_m,.4);
});

test('empty carrier odometer follows the VDT clock without crossing a docking reset', () => {
  const frame=(time_s,travel_m,heading_deg,phase='clear')=>({time_s,heading_deg:0,vdt:{},
    ground_service:{carrier:{equipment:'G2',phase,heading_deg,travel_m}}});
  const a=frame(1,12,359),b=frame(1.5,11,1);
  const mid=interpolateFlight(a,b,.5);
  assert.equal(mid.time_s,1.25);
  assert.equal(mid.ground_service.carrier.travel_m,11.5);
  assert.equal(mid.ground_service.carrier.heading_deg,0);
  assert.equal(b.ground_service.carrier.travel_m,11);
  assert.equal(interpolateFlight(b,frame(2,0,1,'parked'),.5).ground_service.carrier.travel_m,0);
});

test('two analogue sticks change aircraft axes together and centre immediately without a keyboard tap',()=>{
  const {keyboard:k,axes,advance,timers}=pilotKeyboard({family:'multirotor'});
  k.setSticks({lx:.25,ly:.62,rx:-.4,ry:.33});
  assert.deepEqual(axes(),{forward:.33,right:-.4,climb:.62,yaw:.25});
  advance(85);
  k.setProfile('cruise');
  assert.deepEqual(axes(),{forward:.62,right:-.4,climb:-.33,yaw:.25});
  k.setSticks({lx:0,ly:0,rx:-.4,ry:.33});
  assert.deepEqual(axes(),{forward:0,right:-.4,climb:-.33,yaw:0});
  k.releaseAll();
  assert.deepEqual(axes(),{forward:0,right:0,climb:0,yaw:0});
  assert.equal(timers.size,0);
});

test('only new finger input advances the touch revision, not keepalives or keyboard presses',()=>{
  const {keyboard:k,advance}=pilotKeyboard();
  const stamps=[];
  k.send=(_,stamp)=>stamps.push(stamp);
  k.setSticks({lx:0,ly:.35,rx:0,ry:0});
  advance(145);
  assert.deepEqual(stamps,[1,1,1]);
  k.setSticks({lx:0,ly:.35,rx:.7,ry:0});
  k.setSticks({lx:0,ly:0,rx:.7,ry:0});
  k.setSticks(null);
  k.press('KeyW');
  assert.deepEqual(stamps.slice(3),[2,3,undefined,undefined]);
});

test('a frame can confirm held sticks ahead of a delayed timer, but a stale timer cannot replay a move',()=>{
  let now=0,confirmed=true;
  const window={performance:{now:()=>now},clearTimeout(){},setTimeout(){}};
  const sent=[];
  const k=new FlightKeyboard(window,input=>sent.push(input),{confirmTouch:()=>confirmed});
  k.setSticks({lx:.4,ly:0,rx:.6,ry:0});
  now=105;k.flushDueSticks();
  assert.equal(sent.length,2);
  k.setSticks({lx:.4,ly:0,rx:.8,ry:0});
  now+=830;confirmed=false;k.flushDueSticks();
  assert.deepEqual(sent.at(-1),{forward:0,right:0,climb:0,yaw:0});
  assert.equal(sent.length,3);
});

test('reversing a stick beats a scheduled sample and cancels its previous direction',()=>{
  const {keyboard:k,axes,advance}=pilotKeyboard();
  k.setSticks({lx:.4,ly:0,rx:.6,ry:0});
  k.setSticks({lx:.5,ly:0,rx:.8,ry:0});
  k.setSticks({lx:.5,ly:0,rx:-.7,ry:0});
  assert.equal(axes().right,-.7);
  advance(40);assert.equal(axes().right,-.7);
});

test('starting the other hand does not wait behind a pending stick move or a slow frame',()=>{
  for (const firstLeft of [true,false]) {
    const {keyboard:k,axes,advance,sent,timers}=pilotKeyboard({family:'multirotor'});
    const first=amount=>({lx:0,ly:firstLeft?amount:0,rx:firstLeft?0:amount,ry:0});
    k.setSticks(first(.2));
    advance(2);
    k.setSticks(first(.4));
    assert.equal(sent.length,1);
    k.setSticks({lx:0,ly:.4,rx:.4,ry:0});
    assert.deepEqual(axes(),{forward:0,right:.4,climb:.4,yaw:0});
    assert.equal(sent.length,2);
    advance(25);
    assert.equal(sent.length,2);
    k.setSticks(null);
    assert.equal(timers.size,0);
  }
});

test('two moves before the same draw send one complete command before rendering',()=>{
  const {keyboard:k,axes,advance,sent,timers}=pilotKeyboard({family:'multirotor'});
  k.setSticks({lx:.1,ly:.1,rx:.1,ry:.1});
  advance(32);
  k.setSticks({lx:.2,ly:.3,rx:.1,ry:.1});
  k.setSticks({lx:.2,ly:.3,rx:.4,ry:.5});
  k.flushDueSticks();
  assert.equal(sent.length,2);
  assert.deepEqual(axes(),{yaw:.2,climb:.3,right:.4,forward:.5});
  advance(8);
  k.setSticks({lx:.5,ly:.3,rx:.4,ry:.5});k.flushDueSticks();
  assert.equal(sent.length,2,'a fast display still respects the input interval');
  advance(18);
  assert.equal(axes().yaw,.5,'no draw is needed while the map is busy');
  advance(40);
  k.setSticks({lx:.7,ly:.4,rx:.4,ry:.5});
  k.releaseAll();k.flushDueSticks();
  assert.deepEqual(axes(),{yaw:0,climb:0,right:0,forward:0});
  assert.equal(timers.size,0);
});

test('touch motion coalesces, still sends keepalives, and cancellation discards queued motion',()=>{
  const {keyboard:k,axes,sent,advance,timers}=pilotKeyboard({family:'conventional'});
  k.setSticks({lx:0,ly:.1,rx:0,ry:0});
  for(let n=2;n<=8;n++)k.setSticks({lx:0,ly:n/10,rx:0,ry:0});
  assert.equal(sent.length,1);
  advance(25);assert.equal(axes().forward,.8);
  advance(80);assert.equal(sent.length,3);
  k.setSticks({lx:0,ly:.5,rx:0,ry:0});
  k.setSticks(null);
  assert.equal(axes().forward,0);advance(100);
  assert.equal(axes().forward,0);assert.equal(timers.size,0);
});

function pilotKeyboard(options) {
  let now=0, sequence=0;
  const timers=new Map(), sent=[];
  const clock={performance:{now:()=>now},
    setTimeout(fn, delay){ const id=++sequence; timers.set(id,{fn,at:now+delay}); return id; },
    clearTimeout(id){ timers.delete(id); }};
  const advance=ms=>{
    const end=now+ms;
    while(timers.size){
      const [id,job]=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
      if(job.at>end)break;
      now=job.at;
      timers.delete(id);
      job.fn();
    }
    now=end;
  };
  const keyboard=new FlightKeyboard(clock,input=>sent.push({time:now,input}), options);
  return {keyboard,advance,sent,axes:()=>sent.at(-1)?.input,timers};
}

test('keyboard combines translation, ascent and yaw without retained input',()=>{
  const keys=new Set(['ArrowUp','ArrowRight','KeyW','KeyA']);
  assert.deepEqual(flightAxes(keys),{forward:1,right:1,climb:1,yaw:-1});
  keys.add('ArrowDown');keys.delete('ArrowRight');
  assert.deepEqual(flightAxes(keys),{forward:0,right:0,climb:1,yaw:-1});
  assert.deepEqual(flightAxes(new Set()),{forward:0,right:0,climb:0,yaw:0});
  assert.equal(movementKey('ArrowUp'),true);
  assert.equal(movementKey('Enter'),false);
});

test('a short four-axis tap lasts through a 40 ms server step and then returns to neutral',()=>{
  const {keyboard,advance,axes,timers}=pilotKeyboard();
  const chord=['ArrowUp','ArrowRight','KeyW','KeyD'];
  for(const code of chord)keyboard.press(code);
  advance(9);
  for(const code of chord)keyboard.release(code);
  advance(31);
  assert.deepEqual(axes(),{forward:1,right:1,climb:1,yaw:1});
  advance(41);
  assert.deepEqual(axes(),{forward:0,right:0,climb:0,yaw:0});
  assert.equal(timers.size,0,'no idle heartbeat');
});

test('held keys refresh without drawing or repeats, and releasing one axis keeps the others active',()=>{
  const {keyboard,advance,sent,axes,timers}=pilotKeyboard();
  keyboard.press('ArrowUp');
  keyboard.press('ArrowRight');
  advance(500);
  const held=sent.filter(({input})=>input.forward===1&&input.right===1);
  assert.ok(held.length>=6&&held.every(({time},index)=>!index||time-held[index-1].time<140));
  const before=sent.length;
  for(let i=0;i<10;i++)keyboard.press('ArrowUp');
  assert.equal(sent.length,before);
  keyboard.release('ArrowRight');
  assert.deepEqual(axes(),{forward:1,right:0,climb:0,yaw:0});
  keyboard.press('KeyR');
  keyboard.release('KeyR');
  keyboard.releaseAll();
  assert.deepEqual(axes(),{forward:0,right:0,climb:0,yaw:0});
  assert.equal(timers.size,0,'blur or leaving the flight cancels short presses and all repeats');
});

test('a released tap survives a late flight report but a stopped stream or explicit release cannot hold it',()=>{
  const {keyboard,advance,axes,timers}=pilotKeyboard();
  keyboard.observeStep(.04);
  keyboard.press('KeyW'); keyboard.release('KeyW');
  advance(90);
  keyboard.observeStep(.08); keyboard.observeStep(.08);
  assert.equal(axes().climb,1,'one in-flight report or a duplicate does not end the tap');
  keyboard.observeStep(.12);
  assert.equal(axes().climb,0);
  keyboard.press('KeyS'); keyboard.release('KeyS');
  advance(201);
  assert.equal(axes().climb,0,'missing reports cannot extend pilot input indefinitely');
  keyboard.press('KeyW'); keyboard.release('KeyW'); keyboard.releaseAll();
  assert.equal(axes().climb,0);
  assert.equal(timers.size,0);
});

test('opposites cancel immediately and a new direction replaces a previous short tap',()=>{
  const {keyboard,advance,axes}=pilotKeyboard();
  keyboard.press('KeyW');
  keyboard.press('KeyZ');
  keyboard.release('KeyW');
  assert.equal(axes().climb,1);
  keyboard.press('KeyS');
  assert.equal(axes().climb,0);
  keyboard.release('KeyZ');
  keyboard.release('KeyS');
  assert.equal(axes().climb,-1);
  keyboard.press('KeyW');
  assert.equal(axes().climb,1);
  advance(100);
  keyboard.release('KeyW');
  assert.equal(axes().climb,0);
});

test('Shift flies a quarter of the way, in either order with the key it goes with', () => {
  const {keyboard, axes, advance} = pilotKeyboard({family:'multirotor'});
  assert.ok(fineKey('ShiftLeft') && fineKey('ShiftRight') && !fineKey('KeyW') && !movementKey('ShiftLeft'));
  keyboard.press('ShiftLeft');
  assert.equal(axes(), undefined, 'nothing to fly yet, nothing sent');
  keyboard.press('ArrowUp');
  assert.equal(axes().forward, .25);
  keyboard.release('ShiftLeft');
  assert.equal(axes().forward, 1);
  advance(300);
  keyboard.press('ShiftRight');
  assert.equal(axes().forward, .25);
  keyboard.releaseAll();
  assert.deepEqual(axes(), {forward:0, right:0, climb:0, yaw:0});
});

test('Z and X climb and descend on the wing as they do in vertical flight, W and S change the speed', () => {
  const {keyboard, axes} = pilotKeyboard({family:'multirotor'});
  for (const profile of ['multirotor', 'cruise']) {
    keyboard.setProfile(profile);
    keyboard.press('KeyZ'); assert.deepEqual(axes(), {forward:0, right:0, climb:1, yaw:0}); keyboard.releaseAll();
    keyboard.press('KeyX'); assert.deepEqual(axes(), {forward:0, right:0, climb:-1, yaw:0}); keyboard.releaseAll();
  }
  keyboard.press('KeyW'); assert.deepEqual(axes(), {forward:1, right:0, climb:0, yaw:0}); keyboard.releaseAll();
  keyboard.press('KeyS'); assert.deepEqual(axes(), {forward:-1, right:0, climb:0, yaw:0});
});

test('DroneSim pitch and throttle reach their respective hover and wing axes, including a held key during conversion', () => {
  const {keyboard, axes, advance} = pilotKeyboard({family:'multirotor'});
  keyboard.press('ArrowDown');
  keyboard.press('KeyW');
  assert.deepEqual(axes(), {forward:-1, right:0, climb:1, yaw:0});
  keyboard.setProfile('cruise');
  assert.deepEqual(axes(), {forward:1, right:0, climb:1, yaw:0});
  keyboard.releaseAll();
  keyboard.press('ArrowUp');
  keyboard.press('KeyS');
  assert.deepEqual(axes(), {forward:-1, right:0, climb:-1, yaw:0});
  keyboard.setProfile('multirotor');
  assert.deepEqual(axes(), {forward:1, right:0, climb:-1, yaw:0});
  keyboard.releaseAll();
  keyboard.setProfile('conventional');
  keyboard.press('KeyW');
  keyboard.press('KeyS');
  assert.equal(axes().forward, 0, 'throttle and its opposite cancel');
  keyboard.release('KeyS');
  advance(100);
  assert.equal(axes().forward, 1);
  keyboard.releaseAll();
});

test('a released yaw tap and an unchanged held yaw finish their sample across a conversion', () => {
  for (const releaseFirst of [true, false]) {
    const {keyboard, advance, axes, timers} = pilotKeyboard();
    keyboard.press('KeyA');
    advance(5);
    if (releaseFirst) keyboard.release('KeyA');
    keyboard.setProfile('cruise');
    keyboard.release('KeyA');
    advance(36);
    assert.equal(axes().yaw, -1);
    advance(30);
    assert.equal(axes().yaw, 0);
    assert.equal(timers.size, 0);
  }
});

test('keyboard and two fingers can hold one button independently, with immediate visual release and no idle timer', () => {
  const changed = [];
  const {keyboard, axes, advance, timers} = pilotKeyboard({family:'multirotor', onChange:() => changed.push(keyboard.keys.size)});
  keyboard.press('KeyZ');
  keyboard.press('KeyZ', 3);
  keyboard.press('KeyZ', 4);
  keyboard.release('KeyZ', 3);
  keyboard.release('KeyZ');
  assert.deepEqual(changed, [1]);
  assert.equal(axes().climb, 1);
  keyboard.release('KeyZ', 4);
  assert.deepEqual(changed, [1, 0]);
  assert.equal(axes().climb, 1, 'finish a short tap after the highlight clears');
  advance(65);
  assert.equal(axes().climb, 0);
  assert.equal(timers.size, 0);
});

test('VDT body camera pitches above the horizon on pull-up and keeps the signed bank and gimbal offset',()=>{
  const level={pitch_deg:0,roll_deg:0,gimbal_deg:-10};
  assert.deepEqual(onboardAttitude(level,true),{pitch_deg:-10,roll_deg:0});
  const climbing={...level,pitch_deg:22,roll_deg:14};
  assert.deepEqual(onboardAttitude(climbing,true),{pitch_deg:12,roll_deg:14});
  const descending={...level,pitch_deg:-5,roll_deg:-17};
  assert.deepEqual(onboardAttitude(descending,true),{pitch_deg:-15,roll_deg:-17});
});

test('a stabilized drone camera keeps its gimbal look angle and level horizon during the same pull-up',()=>{
  const climbing={pitch_deg:22,roll_deg:14,gimbal_deg:-10};
  assert.deepEqual(onboardAttitude(climbing,false),{pitch_deg:-10,roll_deg:0});
});

test('interpolation crosses compass north without turning the other way',()=>{
  const base={heading_deg:358,north_m:0,east_m:0,altitude_m:2,pitch_deg:0,roll_deg:0,gimbal_deg:-10};
  const next={...base,heading_deg:2,north_m:8,altitude_m:4,gimbal_deg:-30};
  const halfway=interpolateFlight(base,next,.5);
  assert.equal(halfway.heading_deg,0);
  assert.equal(halfway.north_m,4);
  assert.equal(halfway.altitude_m,3);
  assert.equal(halfway.gimbal_deg,-20);
  assert.equal(next.heading_deg,2);
  assert.equal(interpolateFlight({...base,terrain_rise_m:-8},{...next,terrain_rise_m:6},.5).terrain_rise_m,-1);
  assert.equal(interpolateFlight({...base,terrain_rise_m:3},{...next,terrain_rise_m:null},.5).terrain_rise_m,null);
  assert.ok(!('terrain_rise_m' in halfway));
});

test('KP‑2 front tilt follows intermediate native observations',()=>{
  const from={front_tilt_deg:90};
  const to={front_tilt_deg:30};
  assert.equal(interpolateFlight(from,to,.25).front_tilt_deg,75);
  assert.equal(interpolateFlight({},to,.25).front_tilt_deg,30);
});

test('a long playback frame uses measured left and right hinge velocities and individual RPM without overshoot',()=>{
  const frame = (time_s, hinges, rates, rpm) => ({time_s, front_tilt_deg:70,
    north_m:0,east_m:0,altitude_m:20,roll_deg:0,pitch_deg:0,gimbal_deg:0,heading_deg:0,
    rotors_rpm:rpm, vdt:{tilt_from_vertical_deg:hinges,tilt_rate_deg_s:rates,tilt_target_from_vertical_deg:[45,13]}});
  const a = frame(1,[10,30],[0,-8],[10,30,50,70]);
  const b = frame(1.5,[12,28],[8,0],[20,40,60,80]);
  const mid = interpolateFlight(a,b,.5);
  assert.deepEqual(mid.vdt.tilt_from_vertical_deg,[10.5,28.5]);
  assert.equal(mid.front_tilt_deg,70.5);
  assert.deepEqual(mid.rotors_rpm,[15,35,55,75]);
  assert.deepEqual(b.rotors_rpm,[20,40,60,80]);
  assert.deepEqual(mid.vdt.tilt_target_from_vertical_deg,[45,13]);
  // A rate reversal while reports were coalesced cannot push a hinge through either stop.
  const stop = frame(2,[12.01,27.99],[-11,11],[0,0,0,0]);
  for (let i=1; i<100; i++) {
    const [left,right] = interpolateFlight(b,stop,i/100).vdt.tilt_from_vertical_deg;
    assert.ok(left>=12 && left<=12.01 && right<=28 && right>=27.99);
  }
});

test('VDT shows intermediate measured hinges and surfaces while the reported values and commands stay exact',()=>{
  const report = (tilt, surfaces) => ({vdt:{tilt_from_vertical_deg:tilt, surface_deg:surfaces,
    surface_cmd_deg:[20, -10, 10]}});
  const from = report([5, 10], [-2, 6, 12]);
  const to = report([9, 2], [6, 2, 0]);
  const pose = interpolateFlight(from, to, .25);
  assert.deepEqual(pose.vdt.tilt_from_vertical_deg, [6, 8]);
  assert.deepEqual(pose.vdt.surface_deg, [0, 5, 9]);
  assert.deepEqual(to.vdt.surface_deg, [6, 2, 0]);
  assert.equal(pose.vdt.surface_cmd_deg, to.vdt.surface_cmd_deg);
  assert.equal(interpolateFlight(from, to, 1), to);
  assert.equal(interpolateFlight({vdt:{}}, to, .25).vdt.surface_deg, to.vdt.surface_deg);
});

test('A field or runway flight shows its drawn panels between two reports', () => {
  // Left aileron, right aileron, left ruddervator, right ruddervator (catalog.py KP2C_PANELS).
  const report = (time_s, panels) => ({time_s, heading_deg:0, surface_deg:panels});
  const from = report(1, [0, 0, -4, -4]), to = report(1.04, [8, -8, -2, -6]);
  assert.deepEqual(interpolateFlight(from, to, .25).surface_deg, [2, -2, -3.5, -4.5]);
  assert.deepEqual(to.surface_deg, [8, -8, -2, -6]);
  assert.equal(interpolateFlight(from, to, 1), to);
  // The first report with panels, and an aircraft drawn without them.
  const bare = time_s => ({time_s, heading_deg:0});
  assert.equal(interpolateFlight(bare(1), to, .25).surface_deg, to.surface_deg);
  assert.equal('surface_deg' in interpolateFlight(bare(1), bare(1.04), .25), false);
});

test('Mini keeps independent left and right hinge speeds without adding a VDT instrument panel', () => {
  const frame = (time_s, angles, rates) => ({time_s, heading_deg:0, nacelles:{
    tilt_from_vertical_deg: angles, tilt_rate_deg_s: rates, tilt_target_from_vertical_deg:[90,90]}});
  const from = frame(4, [8,22], [0,-20]), to = frame(4.5, [18,12], [20,0]);
  const middle = interpolateFlight(from, to, .5);
  assert.deepEqual(middle.nacelles.tilt_from_vertical_deg, [11.75,15.75]);
  assert.equal(middle.front_tilt_deg, 76.25);
  assert.equal(middle.vdt, undefined);
  assert.deepEqual(to.nacelles.tilt_from_vertical_deg, [18,12]);
  assert.equal(middle.nacelles.tilt_target_from_vertical_deg, to.nacelles.tilt_target_from_vertical_deg);
});

test('flown beside the map, W and S go forward and back, A and D left and right, Q and E turn, Z and X climb and descend',()=>{
  const {keyboard,advance,axes}=pilotKeyboard({family:'multirotor'});
  keyboard.setProfile('direct');
  const each={KeyW:{forward:1},KeyS:{forward:-1},KeyD:{right:1},KeyA:{right:-1},KeyE:{yaw:1},KeyQ:{yaw:-1},KeyZ:{climb:1},KeyX:{climb:-1},
    ArrowUp:{forward:1},ArrowDown:{forward:-1},ArrowRight:{right:1},ArrowLeft:{right:-1}};
  for(const [code,expected] of Object.entries(each)){
    keyboard.press(code);
    assert.deepEqual(axes(),{forward:0,right:0,yaw:0,climb:0,...expected},code);
    keyboard.release(code);advance(400);
    assert.deepEqual(axes(),{forward:0,right:0,yaw:0,climb:0},code+' released');
    assert.equal(movementKey(code),true,code);
  }
  // Forward and to the left while turning right and climbing: the four axes are held at once.
  for(const code of ['KeyW','KeyA','KeyE','KeyZ'])keyboard.press(code);
  assert.deepEqual(axes(),{forward:1,right:-1,yaw:1,climb:1});
  // Back on the two-handed layout the same keys mean what they did.
  keyboard.setProfile('multirotor');
  assert.deepEqual(axes(),{forward:0,right:0,yaw:0,climb:1});
});
