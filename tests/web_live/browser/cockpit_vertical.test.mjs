import assert from 'node:assert/strict';
import test from 'node:test';
import {VERTICAL,belowDecision,heightAlert,heightCue,recordedGuidance,recordedProfile,verticalGuidance,verticalProfile} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_vertical.js';
import {heightWords} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_height_marks.js';

// Up 30 m on the spot, a climb to 350 m, level, a way down to 150 m and the last 70 m on the spot.
const east=m=>127+m/(111320*Math.cos(37.5*Math.PI/180)),at=(m,altitude_m)=>({longitude_deg:east(m),latitude_deg:37.5,altitude_m});
const plan=verticalProfile([at(0,74),at(0,104),at(0,104),at(1500,350),at(1500,350),at(6000,350),at(6000,350),at(8000,150),at(8000,150),at(8000,80)]);
const here=(m,altitude_m,speed=60,vertical=0)=>({...at(m,altitude_m),ground_speed_mps:speed,vertical_mps:vertical});
const near=(value,wanted,by=1)=>assert.ok(Math.abs(value-wanted)<=by,`${value} is not ${wanted}`);

test('without a height at every point of the plan there is nothing to say',()=>{
  assert.equal(verticalProfile([]),null);
  assert.equal(verticalProfile([at(0,10),{longitude_deg:127,latitude_deg:37.5}]),null);
  assert.equal(verticalGuidance(null,here(0,0)),null);
  assert.equal(heightWords(null),'');
});

test('on the spot the goal is where the climb or the descent ends, and the two at one place are told apart by the height',()=>{
  const up=verticalGuidance(plan,here(0,80,0));
  assert.deepEqual([up.kind,up.still,up.goal_m,up.next.kind,up.next.goal_m],['climb',true,104,'climb',350]);
  near(up.rate_mps,3);assert.equal(heightWords(up,{units:'si'}),'수직 상승, 104 m까지');
  assert.equal(heightWords(verticalGuidance(plan,here(0,110,0)),{units:'si'}),'상승, 350 m까지','higher than the lift-off goes: on with the climb');
  const down=verticalGuidance(plan,here(8000,120,0),{height_m:40});
  assert.deepEqual([down.kind,down.still,down.goal_m,down.next],['descend',true,80,null]);
  near(down.rate_mps,-2.5,.01);
  const own=verticalProfile([at(0,74),{...at(0,104),climb_mps:2.1},{...at(0,74),climb_mps:-1.2}]);
  near(verticalGuidance(own,here(0,80,0)).rate_mps,2.1,.01);assert.equal(heightWords(down),'수직 하강, 착륙');
  assert.ok(verticalGuidance(plan,here(8000,84,0),{height_m:4}).rate_mps>-1.01,'slower near the ground');
});

test('a climb goes to its height: above the slope is no fault, under it the climb is steeper, and it ends gently',()=>{
  const on=verticalGuidance(plan,here(750,227)),above=verticalGuidance(plan,here(750,290)),under=verticalGuidance(plan,here(750,190,20));
  near(on.off_m,0);assert.equal(above.off_m,0);near(under.off_m,-37);
  assert.equal(heightWords(above,{units:'si'}),'상승, 350 m까지');
  assert.equal(heightWords(under,{units:'si'}),'37 m 낮음, 상승');
  assert.ok(under.rate_mps>verticalGuidance(plan,here(750,227,20)).rate_mps);
  assert.equal(verticalGuidance(plan,here(750,227,20,7)).rate_mps,7,'a better climb is left to go on');
  near(verticalGuidance(plan,here(1000,346,20,7)).rate_mps,1,.01);
  assert.ok(verticalGuidance(plan,here(1000,362)).rate_mps<0,'back down to it');
});

test('level: the distance to the way down, and back to the height where the aircraft is off it',()=>{
  const cruise=verticalGuidance(plan,here(4000,350));
  assert.equal(cruise.kind,'level');near(cruise.next.distance_m,2000,3);near(cruise.rate_mps,0,.01);
  assert.equal(heightWords(cruise),'2.0 km 뒤 하강');
  assert.equal(heightWords(verticalGuidance(plan,here(1600,350)),{units:'si'}),'4.4 km 뒤 하강');
  const low=verticalGuidance(plan,here(4000,275)),high=verticalGuidance(plan,here(4000,380));
  assert.equal(heightWords(low),'246 ft 낮음, 상승');assert.equal(low.rate_mps,4);
  assert.equal(heightWords(high,{units:'si'}),'30 m 높음, 하강');near(high.rate_mps,-3,.01);
});

test('a way down is a path: over it steeper, under it level until it comes, never a climb',()=>{
  const on=verticalGuidance(plan,here(7000,250,30)),over=verticalGuidance(plan,here(6600,320,30)),under=verticalGuidance(plan,here(6600,250,30));
  near(on.off_m,0);near(on.rate_mps,-3,.05);assert.equal(on.near,true);assert.equal(on.goal_m,150);
  near(over.off_m,30);assert.ok(over.rate_mps<on.rate_mps);assert.equal(heightWords(over,{units:'si'}),'30 m 높음, 하강');
  assert.equal(under.rate_mps,0);assert.equal(heightWords(under,{units:'si'}),'40 m 낮음, 고도 유지');
  assert.ok(verticalGuidance(plan,here(5900,350,60)).rate_mps<-3,'the way down is begun a moment before its place');
});

test('far to the side of the plan nothing is said; a plan that crosses itself is kept to the place it was at',()=>{
  assert.equal(verticalGuidance(plan,{...here(4000,350),latitude_deg:37.5+2000/111320}),null);
  const loop=verticalProfile([at(0,300),at(4000,300),at(4000,200),{longitude_deg:east(2000),latitude_deg:37.52,altitude_m:200},at(2000,200),{longitude_deg:east(2000),latitude_deg:37.48,altitude_m:200}]);
  assert.ok(verticalGuidance(loop,here(2000,250),{kept:1950}).at_m<2100);
  assert.ok(verticalGuidance(loop,here(2000,250),{kept:7000}).at_m>6000);
});

test('a flight calculated beforehand is told by its own path: what it does now, and how far to the next change',()=>{
  // Lift-off, a wait, the climb, level, an early way down, level again to turn the rotors up, down to the approach and the landing.
  const legs=[[0,0,74],[20,0,104],[50,6,104],[110,1500,350],[170,5000,350],[200,7000,280],[260,8200,281],[330,9000,150],[340,9000,151],[400,9000,80]],states=[];
  legs.slice(1).forEach(([t,m,h],i)=>{const [t0,m0,h0]=legs[i];for(let k=0;k<20;k++){const f=k/20,p=at(m0+(m-m0)*f,h0+(h-h0)*f);states.push({time_s:t0+(t-t0)*f,position:{latitude:p.latitude_deg,longitude:p.longitude_deg,altitude_m:p.altitude_m}});}});
  states.push({time_s:400,position:{latitude:37.5,longitude:east(9000),altitude_m:80}});
  const profile=recordedProfile(states),say=(t,altitude_m,vertical_mps=0)=>recordedGuidance(profile,t,{altitude_m,vertical_mps});
  const words=(...given)=>heightWords(say(...given),{units:'si'});
  assert.deepEqual(['',words(5,80,1.5),words(40,104),words(80,230,4)],['','수직 상승, 104 m까지','상승, 350 m까지','상승, 350 m까지']);
  assert.equal(words(146,350),'1.4 km 뒤 하강');assert.equal(words(185,315,-2),'하강, 280 m까지');
  assert.equal(words(230,280),'600 m 뒤 하강');assert.equal(words(300,205,-2),'하강, 150 m까지');assert.equal(words(370,115,-1.2),'수직 하강, 착륙');
  const down=say(185,315,-2.3);
  assert.deepEqual([down.off_m,down.rate_mps,down.near],[0,-2.3,false]);assert.equal(say(320,170,-2).near,true);
  assert.equal(heightCue({...down,vertical_mps:-2.3,speed_mps:60,tilt_deg:88}).degrees,0,'it is where it wants to be');
  assert.equal(recordedProfile([]),null);assert.equal(recordedGuidance(null,5,{altitude_m:80}),null);
});

test('the lever answers while the rotors carry the aircraft, the nose once the wing does, back in the middle when it is right',()=>{
  const cue=(more)=>heightCue({rate_mps:3,vertical_mps:0,speed_mps:50,tilt_deg:88,...more});
  assert.equal(cue({speed_mps:2,tilt_deg:0}).axis,'lever');assert.equal(cue({speed_mps:2,tilt_deg:0}).share,1);
  assert.equal(cue({tilt_deg:20}).axis,'lever');assert.equal(cue({wing:false}).axis,'lever');
  assert.equal(cue().axis,'nose');near(cue().degrees,3.43,.05);
  assert.equal(cue({vertical_mps:3}).degrees,0);assert.ok(cue({vertical_mps:6}).degrees<0);
  assert.equal(cue({rate_mps:400}).degrees,VERTICAL.bar_deg);
  assert.equal(cue({vertical_mps:null}),null);
});

test('a level height that was reached and left by more than 60 m is an alert, until it is within 45 m again',()=>{
  const go=(was,...offs)=>offs.reduce((w,off_m)=>heightAlert({kind:'level',off_m},w),was);
  assert.equal(go({},-80).off,false,'not reached yet');
  assert.equal(go({},-80,-20,-61).off,true);assert.equal(go({},0,-61,-50).off,true);assert.equal(go({},0,-61,-40).off,false);
  assert.deepEqual(heightAlert({kind:'descend',off_m:90},{on:true,off:true}),{on:false,off:false});
  assert.deepEqual(heightAlert(null,{on:true}),{on:false,off:false});
});

test('the decision height counts on the way down only, and holds while the aircraft neither climbs nor falls',()=>{
  const under=more=>belowDecision({height_m:40,airborne:true,vertical_mps:-2,kind:'descend',...more});
  assert.equal(under(),true);assert.equal(under({height_m:90}),false);assert.equal(under({airborne:false}),false);
  assert.equal(under({vertical_mps:2}),false);assert.equal(under({kind:'climb'}),false);assert.equal(under({height_m:null}),false);
  assert.equal(under({vertical_mps:0,was:true}),true);assert.equal(under({vertical_mps:0}),false);
});

test('on the ground the words say what the lift-off goes to',()=>{
  assert.equal(heightWords(verticalGuidance(plan,here(0,74,0)),{airborne:false,units:'si'}),'이륙, 350 m까지');
  assert.equal(heightWords(verticalGuidance(plan,here(8000,80,0)),{airborne:false}),'');
});
