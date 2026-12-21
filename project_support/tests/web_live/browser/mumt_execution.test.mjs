// MUMT 임무 수행 page: what it makes of the run's status (run_view.js) and how it is wired in.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {agentRows,clock,missionFocus,notices,planFeatures,planPoints,promptFocus,promptView,runSummary,shown,targetCounts,targetRows}
  from '../../../../user_application/web/domains/mumt/execution/run_view.js';
import {MAP_LAYERS,shownPlanFeatures} from '../../../../user_application/web/domains/mumt/execution/mumt_map_tools.js';
import {MumtExecutionStudio} from '../../../../user_application/web/domains/mumt/execution/mumt_execution_studio.js';
import {MumtRunLayer} from '../../../../digital_twin/visualization/web/mumt_run_layer.js';

const read=path=>readFileSync(new URL(`../../../../${path}`,import.meta.url),'utf8');
const uav={aircraftID:4,isUnmanned:true,coordinate:{latitude:38,longitude:127.4,altitude:1234.4},velocity:{speed:40,heading:-30},
  attitude:{roll:2,pitch:-1,yaw:330},fuel:80,health:1,phase:'route',inputMissionID:2,
  unmannedInfo:{flightMode:7,sensorInfo:{filming:1,footprintCornerList:[{latitude:38,longitude:127.4},{latitude:38.01,longitude:127.4},{latitude:38.01,longitude:127.41}]},
    targetFollowing:{targetID:3}}};
const lah={aircraftID:1,isUnmanned:false,coordinate:{latitude:38,longitude:127.4,altitude:500},velocity:{},health:2,mannedInfo:{weapons:{}}};

test('an aircraft row: its name, what it is doing, height, speed in km/h, and nothing made up',()=>{
  const [drone,heli]=agentRows({agentStateList:[uav,lah]});
  assert.deepEqual([drone.name,drone.phaseText,drone.altitude,drone.speedKmh,drone.heading,drone.following,drone.mission],['UAV#1','경로',1234,144,330,3,2]);
  assert.ok(drone.filming&&drone.unmanned&&drone.alive);
  assert.equal(heli.name,'지휘기');assert.equal(heli.alive,false,'health 2 is a lost aircraft');
  assert.equal(heli.speedKmh,null,'an unknown speed stays unknown');assert.equal(shown(heli.speedKmh,' km/h'),'—');
});

test('targets: hidden until found, found until destroyed, counted plainly',()=>{
  const rows=targetRows({targetList:[{targetID:1,targetType:1,detected:false},{targetID:2,targetType:3,detected:true,watcher:{aircraftID:5},targetInFrame:1},
    {targetID:3,targetType:6,detected:true,isDestroyed:1}]});
  assert.deepEqual(rows.map(row=>[row.name,row.state]),[['전차','hidden'],['방사포','found'],['경계초소','destroyed']]);
  assert.equal(rows[1].watcher,5);assert.ok(rows[1].inFrame);
  assert.deepEqual(targetCounts(rows),{total:3,found:2,destroyed:1});
});

test('the run summary: state words, the clock, which mission of how many',()=>{
  const summary=runSummary({run:{state:'running',simTimeS:3725.9,speed:10,planName:'정찰',revision:3,inputMissionIDs:[11,12,13],currentInputMissionID:12}});
  assert.deepEqual([summary.stateText,summary.time,summary.mission,summary.missions,summary.playing,summary.speed],['수행 중','01:02:05',2,3,true,10]);
  assert.equal(runSummary({}).stateText,'임무 없음');assert.equal(clock(-5),'00:00:00');
  // A question never stops the run; an approval holds it to real time and says so.
  const asking=runSummary({run:{state:'running',speed:30,waiting:true,holdSpeed:1}});
  assert.deepEqual([asking.stateText,asking.playing,asking.held],['결정 대기 · 1×',true,true]);
  assert.equal(runSummary({run:{state:'running',speed:30,waiting:true,holdSpeed:null}}).stateText,'결정 대기');
});

test('the plan is drawn once: mission shapes, each aircraft\'s routes in its colour, the reference points',()=>{
  const plan={routes:[{aircraftID:4,unmanned:true,points:[{latitude:38,longitude:127.4},{latitude:38.1,longitude:127.5}]},{aircraftID:1,unmanned:false,points:[{latitude:38,longitude:127.4}]}],
    missions:[{lines:[{points:[{latitude:38,longitude:127},{latitude:38,longitude:127.1}]}],areas:[{isHole:true,points:[{latitude:38,longitude:127},{latitude:38.1,longitude:127},{latitude:38.1,longitude:127.1}]}]}],
    reference:{takeOver:[{latitude:38,longitude:127}],handOver:[],rtb:[{latitude:37.9,longitude:127}]}};
  const features=planFeatures(plan);
  const kinds=features.map(feature=>feature.kind);
  assert.deepEqual(kinds,['mission_line','mission_area','route','takeover','rtb'],'a one-point route is not drawn as a line');
  assert.equal(features[2].dashed,true,'UAV routes are dashed');assert.equal(features[1].dashed,true,'an excluded area is dashed');
  assert.equal(planPoints(plan).length,3+2+3);
});

test('a target reads as DSS_KU\'s engagement monitor read it, with who is on it',()=>{
  const rows=targetRows({targetList:[{targetID:1,targetType:1,detected:true,engagement:'tracked',trackedBy:5},
    {targetID:2,targetType:2,detected:true,engagement:'assigned',assignedTo:3},{targetID:3,targetType:3,engagement:'hidden'}]});
  assert.deepEqual(rows.map(row=>[row.engagementText,row.by]),[['추적',5],['공격 할당',3],['미탐지',null]]);
});

test('the questions read in the operator\'s words: mission done, options with their effects, all done',()=>{
  const mission=promptView({run:{canRepeat:true,prompt:{id:4,kind:'mission',index:3,count:8}}});
  assert.equal(mission.title,'협업기저임무 완료');assert.match(mission.text,/임무 3\/8을 마쳤습니다/);
  assert.deepEqual(mission.actions.map(action=>action.choice),['next','repeat']);
  const options=promptView({run:{prompt:{id:5,kind:'options',targetType:1,trackedBy:5,options:[
    {id:'attack',name:'공격 특화',recommend:true,shooter:3,distanceM:2140,effects:{survival:-1,time:-1,recognition:0}},
    {id:'avoid',name:'공격 배제',recommend:false,effects:{survival:1,time:1,recognition:0}}]}}});
  assert.equal(options.text,'UAV#2가 전차를 추적하고 있습니다.');
  assert.equal(promptView({run:{prompt:{id:7,kind:'options',targetType:6,trackedBy:4,options:[]}}}).text,'UAV#1이 경계초소를 추적하고 있습니다.');
  assert.equal(options.options[0].detail,'편대기2 · 2.1 km');
  assert.deepEqual(options.options[0].effects.map(effect=>`${effect.label} ${effect.word}`),['생존율 저하','소요 시간 증가','촬영 효과 유지']);
  assert.deepEqual(options.options[1].effects.map(effect=>effect.tone),['up','up','same']);
  assert.deepEqual(options.actions.map(action=>action.choice),['keep']);
  assert.equal(promptView({run:{prompt:{id:6,kind:'done'}}}).actions[0].choice,'ok');
  assert.equal(promptView({run:{prompt:{id:6,kind:'done'}}}).options,undefined,'no option list where there are no options');
  assert.equal(promptView({run:{}}),null);
});

test('notices are a word for what changed, never a log',()=>{
  const before={targetList:[{targetID:1,targetType:1,engagement:'tracked',detected:true,trackedBy:5},{targetID:2,targetType:2}],
    agentStateList:[{aircraftID:4,isUnmanned:true,health:1}]};
  const after={targetList:[{targetID:1,targetType:1,isDestroyed:1,detected:true},{targetID:2,targetType:2,detected:true,engagement:'found'}],
    agentStateList:[{aircraftID:4,isUnmanned:true,health:2}]};
  assert.deepEqual(notices(before,after),['전차 파괴','장갑차 발견','UAV#1 손실']);
  assert.deepEqual(notices(after,after),[]);
});

test('the 시각화 tool hides plan marks by layer and keeps the rest',()=>{
  assert.deepEqual(MAP_LAYERS.map(([key])=>key),['routes','trails','missions','reference','footprints','targets','labels']);
  const features=[{kind:'route'},{kind:'mission_area'},{kind:'takeover'},{kind:'rtb'}];
  assert.deepEqual(shownPlanFeatures(features,{routes:false,missions:true,reference:false}).map(f=>f.kind),['mission_area']);
});

test('a mission is framed on its areas and routes; a question on its target and the aircraft tracking it',()=>{
  const plan={missions:[{inputMissionID:2,areas:[{points:[{latitude:38,longitude:127.4},{latitude:38.1,longitude:127.5},{latitude:38,longitude:127.5}]}]},
    {inputMissionID:3,lines:[{points:[{latitude:37,longitude:127},{latitude:37.1,longitude:127}]}]}],
    routes:[{aircraftID:4,inputMissionID:2,points:[{latitude:38.2,longitude:127.4}]},{aircraftID:5,inputMissionID:3,points:[{latitude:37,longitude:126.9}]}]};
  assert.equal(missionFocus(plan,2).length,4,'mission 2: its area and its route, not mission 3');
  assert.deepEqual(missionFocus(plan,9),[]);
  const status={run:{prompt:{kind:'options',targetID:7,trackedBy:5}},targetList:[{targetID:7,coordinate:{latitude:38.05,longitude:127.45,altitude:300}}],
    agentStateList:[{aircraftID:5,coordinate:{latitude:38.04,longitude:127.43,altitude:1200}},{aircraftID:4,coordinate:{latitude:38,longitude:127.4}}]};
  assert.deepEqual(promptFocus(status).map(point=>point.altitude),[300,1200]);
  assert.deepEqual(promptFocus({run:{prompt:{kind:'mission'}}}),[],'a mission question has no target to look at');
});

test('the director flies to a new mission, a question\'s target, the end, and keeps off a followed or held view',()=>{
  const flown=[];
  const layer={frame:(points,options)=>flown.push([points.length,options.duration,Number(options.pitch.toFixed(2))]),follow:()=>{},
    aircraftPoints:ids=>[...ids].map(()=>({latitude:38,longitude:127.4}))};
  const studio=new MumtExecutionStudio({document:{},host:{}});
  const turns=[];
  studio.layer=layer;studio.planRevision=3;
  studio.plan={missions:[{inputMissionID:1,areas:[{points:[{latitude:38,longitude:127.4},{latitude:38.1,longitude:127.5},{latitude:38,longitude:127.5}]}]},
    {inputMissionID:2,lines:[{points:[{latitude:38.2,longitude:127.6},{latitude:38.3,longitude:127.6}]}]}],routes:[]};
  studio.el={mission:{classList:{remove:()=>{},add:name=>turns.push(name)},offsetWidth:0}};
  const agents=[{aircraftID:4,isUnmanned:true,inputMissionID:2,coordinate:{latitude:38.2,longitude:127.6}}];
  const status=(mission,extra={})=>({run:{state:'running',revision:3,inputMissionIDs:[1,2],currentInputMissionID:mission,...extra},agentStateList:agents,
    targetList:[{targetID:7,coordinate:{latitude:38.25,longitude:127.62}}]});
  const go=(before,after)=>studio.direct(before,after,runSummary(after));
  go(null,status(1));
  assert.deepEqual(flown,[],'the plan flies in when it is drawn, not here');
  go(status(1),status(2));
  assert.deepEqual(flown.at(-1),[3,2.2,-1.15],'mission 2: its corridor and the aircraft on it, at a slant');
  assert.deepEqual(turns,['mx-turn'],'and the mission number turns over');
  go(status(2),status(2,{prompt:{id:9,kind:'options',targetID:7,trackedBy:4}}));
  assert.deepEqual(flown.at(-1),[2,1.6,-1],'the target asked about and the aircraft tracking it');
  studio.followed=4;go(status(2),status(1));studio.followed=null;
  studio.userCameraAt=performance.now();go(status(1),status(2));studio.userCameraAt=-Infinity;
  studio.autoCamera=false;go(status(2),status(1));studio.autoCamera=true;
  assert.equal(flown.length,2,'a followed aircraft, a person who just moved the map, the switch off: the view stays');
  go(status(1),status(1,{allMissionsComplete:true}));
  assert.deepEqual(flown.at(-1),[5,2.4,-1.57],'the end: the whole plan from straight above');
});

test('the helicopters\' tracks never run ahead of them, at 30x as at 1x',()=>{
  let clock=1000;
  const real=Object.getOwnPropertyDescriptor(globalThis,'performance');
  Object.defineProperty(globalThis,'performance',{value:{now:()=>clock},configurable:true,writable:true});
  globalThis.requestAnimationFrame??=()=>0;globalThis.cancelAnimationFrame??=()=>{};
  try{
    const anything=new Proxy(function(){},{get:(_,key)=>key==='then'?undefined:anything,apply:()=>anything,construct:()=>anything});
    const colour={withAlpha:()=>colour};
    const C=new Proxy({},{get:(_,key)=>key==='Cartesian3'?{fromDegrees:(lon,lat,alt)=>({lon,lat,alt})}
      :key==='Color'?{fromCssColorString:()=>colour,WHITE:colour,GRAY:colour}:anything});
    const layer=new MumtRunLayer({C,viewer:anything},{fetch:()=>Promise.resolve({ok:false})});
    for(const speed of [1,30]){
      let lat=38,ahead=0;const id=speed===1?4:5;
      for(let n=0;n<40;n++){
        layer.update({run:{simTimeS:n*.2*speed},agentStateList:[{aircraftID:id,isUnmanned:true,coordinate:{latitude:lat,longitude:127.4,altitude:1200},
          velocity:{speed:40,heading:0},attitude:{}}]},{speed,playing:true});
        for(let frame=0;frame<12;frame++){
          clock+=1000/60;layer.tick(clock);
          const item=layer.aircraft.get(id);
          for(const point of item.trail)ahead=Math.max(ahead,(point.lat-item.shown.lat)*111320);
        }
        lat+=40*.2*speed/111320;
      }
      assert.ok(ahead<1,`${speed}x: a track point ${ahead.toFixed(0)} m ahead of the aircraft`);
    }
  }finally{if(real)Object.defineProperty(globalThis,'performance',real);}
});

test('the page is wired: the studio entry, the solution mode, the run API, and no log on screen',()=>{
  const app=read('user_application/web/app.js'),studio=read('user_application/web/domains/mumt/execution/mumt_execution_studio.js');
  assert.match(app,/mumt_execution:\(\)=>import\('\.\/domains\/mumt\/execution\/mumt_execution_studio\.js'\)/);
  assert.match(app,/new MumtExecutionStudio\(\{document,window,host\}\)\.start\(\)/);
  const solution=JSON.parse(read('user_application/solutions/mumt/mission_sim/solution.json'));
  assert.ok(solution.stages.flatMap(stage=>stage.items).some(item=>item.opens==='mumt_execution'));
  for(const path of ['/api/mumt/run','/api/mumt/run/plan','/api/mumt/run/sources'])assert.ok(studio.includes(`'${path}'`),path);
  assert.doesNotMatch(studio,/console\.log|class:'[^']*log/,'no log panel and no console noise');
  // It reads only while open and visible.
  assert.match(studio,/visibilitychange/);assert.match(studio,/this\.document\.hidden/);
  assert.match(read('user_application/web/domains/mumt/execution/mumt_execution.css'),/prefers-reduced-motion/);
});

test('the page names targets as the contract does, and no target is a person',async()=>{
  const {TARGET_NAMES}=await import('../../../../user_application/web/domains/mumt/execution/run_view.js');
  const contract=readFileSync(new URL('../../../../digital_twin/contracts/mumt.py',import.meta.url),'utf8');
  const block=contract.slice(contract.indexOf('TARGET_TYPES = {'));
  const names=Object.fromEntries([...block.slice(0,block.indexOf('}')).matchAll(/(\d+): '([^']+)'/g)].map(([,id,name])=>[id,name]));
  assert.deepEqual(Object.fromEntries(Object.entries(TARGET_NAMES).map(([id,name])=>[String(id),name])),names);
  for(const name of Object.values(TARGET_NAMES))assert.doesNotMatch(name,/군인|병사|보병|인원|사람/);
});
