// MUMT · FighterSim page: what it makes of the run's status (air_view.js), the map's geometry
// helpers (mumt_air_layer.js), and how it is wired in.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {aircraftRows,aircraftWord,approvalText,clock,enemyCounts,enemyRows,hoverLines,metricRows,newEvents,phaseFocus,phaseRows,radarReach,scenarioPoints,
  summary,waitingApprovals} from '../../../../user_application/web/domains/mumt/air/air_view.js';
import {AIR_MODELS,DF,MumtAirLayer,beamReach,bearingDeg,destination,dfNoise,distanceM,jammed} from '../../../../digital_twin/visualization/web/mumt_air_layer.js';
import {easeInOut} from '../../../../digital_twin/visualization/web/mumt_camera.js';
import {AIR_LAYERS,AirTeamingStudio} from '../../../../user_application/web/domains/mumt/air/air_studio.js';

const read=path=>readFileSync(new URL(`../../../../${path}`,import.meta.url),'utf8');
const lead={id:'lead1',callsign:'보라매 1',role:'lead',side:'blue',model:'kf21',latitude:38,longitude:127.6,altitude:6100.4,speed:250,
  state:'flying',task:'편대 지휘',link:null,gnss:{state:'ok',errorM:0},weapons:{BOMB:2,STANDOFF:1}};
const wing={id:'w11',callsign:'매 11',role:'wingman',side:'blue',model:'lowus',latitude:38.01,longitude:127.62,altitude:5800,speed:240,
  state:'flying',task:'전방 탐지',link:{quality:.2,state:'lost'},gnss:{state:'jammed',errorM:85}};
const bandit={id:'r1',callsign:'적기 1',role:'bandit',side:'red',model:'bandit_fighter',latitude:38.3,longitude:128,altitude:7000,speed:260,state:'flying'};
const coverage=Array.from({length:72},(_,i)=>[i*5,i===18?3300:11000]);
const radar={id:'s1',type:'SAM-A',name:'방공기지 A형',latitude:38.2,longitude:128.05,altitude:420,state:'jammed',
  estimate:{latitude:38.2004,longitude:128.0503,errorM:104},radar:{on:true,rangeM:11000,coverage},engagementRangeM:25000};

test('the run in words: state, clock, the phase at hand of how many',()=>{
  const s=summary({run:{state:'running',simTimeS:1925.4,speed:10,revision:2,scenarioID:'air_defense_breakthrough'},scenario:{title:'방공망 돌파 미션'},
    phase:{index:2,id:'jam',name:'재밍 회랑 형성',detail:'까치 1이 레이더를 재밍합니다'},phases:[{},{},{},{}]});
  assert.deepEqual([s.stateText,s.time,s.phaseIndex,s.phaseCount,s.phaseName,s.title,s.playing],['수행 중','00:32:05',3,4,'재밍 회랑 형성','방공망 돌파 미션',true]);
  assert.equal(summary({}).stateText,'시나리오 없음');assert.equal(clock(-1),'00:00:00');
  assert.deepEqual(phaseRows({phases:[{id:'a',name:'집결',state:'done'},{id:'b',name:'침투'}]}).map(row=>[row.index,row.state]),[[1,'done'],[2,'pending']]);
});

test('an aircraft in the fewest words: lost, then what the jamming does to it, then its task',()=>{
  assert.deepEqual(aircraftWord({...wing,state:'lost'}),{text:'손실',tone:'danger'});
  assert.deepEqual(aircraftWord(wing),{text:'링크 끊김',tone:'danger'});
  assert.deepEqual(aircraftWord({...wing,link:{state:'good'}}),{text:'GPS 재밍',tone:'caution'});
  assert.deepEqual(aircraftWord({...wing,link:{state:'degraded'},gnss:{state:'ok'}}),{text:'링크 약함',tone:'caution'});
  assert.deepEqual(aircraftWord(lead),{text:'편대 지휘',tone:''});
  const [row]=aircraftRows({aircraft:[lead]});
  assert.deepEqual([row.callsign,row.roleText,row.altitude,row.speedKmh,row.alive],['보라매 1','편대장기',6100,900,true]);
  assert.deepEqual(row.weapons,[['BOMB',2],['STANDOFF',1]]);
  assert.equal(aircraftRows({aircraft:[{id:3,role:'swarm'}]})[0].speedKmh,null,'an unknown speed stays unknown');
});

test('a jammed radar shows its clear range and the notch',()=>{
  assert.deepEqual(radarReach(radar),{clearKm:11,leastKm:3.3,notched:true});
  assert.equal(radarReach({radar:{on:false}}),null);
  assert.equal(radarReach({radar:{on:true,rangeM:11000,coverage:coverage.map(([b])=>[b,10800])}}).notched,false);
});

test('the enemy as known: sites, targets and enemy fighters, the unknown last, counted plainly',()=>{
  const status={threats:[{id:'u',name:'미상 진지',state:'unknown'},radar,{id:'p',name:'기습 진지',state:'unknown',hidden:true}],
    targets:[{id:'t1',name:'지휘 기지',state:'destroyed'}],aircraft:[lead,bandit]};
  const rows=enemyRows(status);
  assert.deepEqual(rows.map(row=>[row.kind,row.name,row.stateText]),
    [['threat','방공기지 A형','재밍 중'],['aircraft','적기 1','적 전투기'],['target','지휘 기지','파괴'],['threat','미상 진지','미식별']]);
  assert.deepEqual(enemyCounts(status),{total:4,known:3,destroyed:1});
  assert.equal(enemyRows({aircraft:[{...bandit,model:'swarm_drone',state:'lost'}]})[0].stateText,'격추');
  assert.equal(aircraftRows({aircraft:[{...bandit,model:'swarm_drone'}]})[0].roleText,'적 무인기');
});

test('the effect numbers are the deck\'s, as the run reports them',()=>{
  const rows=metricRows({metrics:{geolocErrorM:{start:570,now:98.6},detectRangeKm:{clear:11,jammed:3.3},auctionRounds:2,
    exposureS:{straight:34,masked:4,flown:3.6},targetsDestroyed:3,targetsTotal:5,linkLossS:42.4}});
  assert.deepEqual(rows.map(row=>`${row.label} ${row.value}`),['위협 위치 오차 570 → 99 m','적 레이더 탐지거리 11.0 → 3.3 km','임무 할당 입찰 2회',
    '레이더 노출 34 → 4 초','표적 파괴 3 / 5','링크 끊김 42초']);
  assert.deepEqual(metricRows({metrics:{auctionRounds:0,linkLossS:0,detectRangeKm:{clear:11,jammed:11}}}),[],'nothing shown that has not happened');
});

test('an approval being waited on reads who approves, what, and how long so far',()=>{
  const status={run:{simTimeS:400},aircraft:[lead],tasks:[{id:'t_tel1',name:'발사 차량 1 공격'},{id:'t_b1',name:'적기 1 요격'}],
    approvals:[{id:'ap-1',task:'t_tel1',aircraft:'lead1',approver:'command',state:'waiting',requestedS:382},
      {id:'ap-2',task:'t_b1',aircraft:'w11',approver:'lead1',state:'waiting',requestedS:398},{id:'ap-0',task:'t_b1',state:'approved'}]};
  assert.deepEqual(waitingApprovals(status).map(row=>[row.by,row.task,row.waitS]),[['본부','발사 차량 1 공격',18],['보라매 1','적기 1 요격',2]]);
  assert.equal(approvalText(status),'승인 대기 · 본부 · 발사 차량 1 공격 · 18초 · 외 1건');
  assert.equal(approvalText({approvals:[{state:'approved'}]}),null);
});

test('a radar warning shows on our aircraft; an enemy aircraft no sensor holds is not yet known',()=>{
  assert.deepEqual(aircraftWord({...lead,tracked:true}),{text:'레이더 경보',tone:'caution'});
  assert.deepEqual(aircraftWord({...wing,link:{state:'good'},tracked:true}),{text:'GPS 재밍',tone:'caution'},'GPS jamming comes first');
  const rows=enemyRows({aircraft:[{...bandit,tracked:false},{...bandit,id:'r2',callsign:'적기 2',tracked:true}]});
  assert.deepEqual(rows.map(row=>[row.name,row.stateText]),[['적기 2','적 전투기'],['적기 1','미탐지']]);
});

test('an airborne radar\'s fan is its reach ahead of the nose, turned with the aircraft',()=>{
  const coverage=Array.from({length:72},(_,i)=>{const bearing=i*5,off=((bearing-350+540)%360)-180;
    return [bearing,Math.abs(off)<=60?(bearing===0?17000:45000):0];});
  const fan=MumtAirLayer.prototype.radarFan.call({},{radar:{on:true,coverage},heading:350,state:'flying'});
  assert.equal(fan.length,25);
  assert.deepEqual(fan[0],[-60,45000]);assert.deepEqual(fan.at(-1),[60,45000]);
  assert.deepEqual(fan.find(([offset])=>offset===10),[10,17000],'the jammer\'s notch, 10 degrees right of the nose');
  assert.equal(MumtAirLayer.prototype.radarFan.call({},{radar:{on:true,coverage},heading:0,state:'lost'}),null);
  assert.equal(MumtAirLayer.prototype.radarFan.call({},{radar:null}),null);
});

test('a DF line\'s noise is averaged over measurements, so the line sways instead of jumping',()=>{
  assert.equal(dfNoise(undefined,1.8,0),0,'the first measurement starts the average at no turn');
  let noise=0;const draws=[1.9,-2.2,2.4,-1.7,2.1,-2.6,1.5,-1.9];
  const steps=draws.map(draw=>{const before=noise;noise=dfNoise(noise,draw,1);return Math.abs(noise-before);});
  assert.ok(Math.max(...steps)<.4,'one measurement a second moves the line by a fraction of a degree, not its ±2°');
  assert.ok(Math.abs(dfNoise(0,2,30)-2*DF.maxAlpha)<1e-9,'however long since the last one, one measurement counts for at most maxAlpha');
  assert.ok(Math.abs(dfNoise(179,-179,1)-(179+2*(1-Math.exp(-1/DF.tauS))))<1e-9,'turns the short way across north');
});

test('an aircraft\'s trail never runs ahead of it, at 30x as at 1x',()=>{
  let clock=1000;
  const real=Object.getOwnPropertyDescriptor(globalThis,'performance');
  Object.defineProperty(globalThis,'performance',{value:{now:()=>clock},configurable:true,writable:true});
  globalThis.requestAnimationFrame??=()=>0;globalThis.cancelAnimationFrame??=()=>{};
  try{
    const anything=new Proxy(function(){},{get:(_,key)=>key==='then'?undefined:anything,apply:()=>anything,construct:()=>anything});
    const colour={withAlpha:()=>colour};
    const C=new Proxy({},{get:(_,key)=>key==='Cartesian3'?{fromDegrees:(lon,lat,alt)=>({lon,lat,alt})}
      :key==='Color'?{fromCssColorString:()=>colour,WHITE:colour,GRAY:colour}:anything});
    const layer=new MumtAirLayer({C,viewer:anything});
    for(const speed of [1,30]){
      let lat=38,ahead=0;
      for(let n=0;n<40;n++){
        layer.update({run:{simTimeS:n*.2*speed},aircraft:[{id:`f${speed}`,role:'lead',side:'blue',model:'kf21',latitude:lat,longitude:127.6,
          altitude:6000,heading:0,speed:250,state:'flying'}]},{speed,playing:true});
        for(let frame=0;frame<12;frame++){
          clock+=1000/60;layer.tick(clock);
          const item=layer.aircraft.get(`f${speed}`);
          for(const point of item.trail)ahead=Math.max(ahead,(point.lat-item.shown.lat)*111320);
        }
        lat+=250*.2*speed/111320;
      }
      assert.ok(ahead<1,`${speed}x: a trail point ${ahead.toFixed(0)} m ahead of the aircraft`);
    }
  }finally{if(real)Object.defineProperty(globalThis,'performance',real);}
});

test('a new phase is framed on the aircraft it gave a new task and what is near them',()=>{
  const before={aircraft:[{...lead,task:'집결'},{...wing,task:'편대 유지'},{id:'s1',callsign:'벌떼 1',role:'swarm',side:'blue',latitude:38.4,longitude:128.2,task:'대기'}]};
  const after={aircraft:[{...lead,task:'집결'},{...wing,task:'방공기지 A 격파'},{id:'s1',callsign:'벌떼 1',role:'swarm',side:'blue',latitude:38.4,longitude:128.2,task:'대기'}],
    threats:[{...radar,latitude:38.1,longitude:127.7},{id:'far',latitude:37.7,longitude:128.3,state:'located'},{id:'h',latitude:38.02,longitude:127.63,state:'unknown',hidden:true}],
    targets:[{id:'t',latitude:38.05,longitude:127.65,state:'found'}]};
  const focus=phaseFocus(before,after);
  assert.equal(focus.length,3,'the wingman, the type A site and the target near it; not the far site, the hidden one, or the unchanged aircraft');
  assert.ok(focus.some(point=>point.latitude===38.1)&&focus.some(point=>point.latitude===38.05));
  assert.equal(phaseFocus(before,before),null,'no new task, no focus: the camera frames what is in play instead');
  assert.equal(phaseFocus(null,after),null);
});

test('the camera\'s own moves ease in and out',()=>{
  assert.equal(easeInOut(0),0);assert.equal(easeInOut(1),1);assert.equal(easeInOut(.5),.5);
  const steps=Array.from({length:11},(_,i)=>easeInOut(i/10));
  assert.ok(steps.every((value,i)=>i===0||value>=steps[i-1]),'never goes back');
  assert.ok(steps[1]<.01&&steps[9]>.99,'slow out and slow in');
});

test('the director flies a scenario in, each phase to its focus, and keeps off a followed or held view',()=>{
  const flown=[];
  const layer={overview:options=>flown.push(['overview',options.duration]),frame:(points,options)=>flown.push(['frame',points.length,options.duration]),
    points:kind=>kind==='all'?[{},{},{},{}]:[{},{}]};
  const studio=new AirTeamingStudio({document:{},host:{},timers:{set:fn=>{fn();return 1;},clear:()=>{}}});
  const turns=[];
  studio.layer=layer;studio.el={phase:{classList:{remove:()=>{},add:name=>turns.push(name)},offsetWidth:0}};
  const status=(phase,extra={})=>({run:{state:'running',revision:4,simTimeS:phase*100},phase:{index:phase},phases:[{},{},{}],aircraft:[],...extra});
  const go=(before,after)=>{studio.status=after;studio.direct(before,after,summary(after));};
  go(null,status(0));
  assert.deepEqual(flown,[['overview',1.8]],'a scenario just opened flies in');
  go(status(0),status(0));
  assert.equal(flown.length,1,'the same phase moves nothing');
  go(status(0),status(1));
  assert.deepEqual(flown.at(-1),['frame',2,2.2],'nobody got a new task: what is in play');
  assert.deepEqual(turns,['ax-turn'],'and the banner turns over');
  go(status(1,{aircraft:[{id:'a',side:'blue',latitude:38,longitude:127.6,task:'x'}]}),status(2,{aircraft:[{id:'a',side:'blue',latitude:38,longitude:127.6,task:'y'}]}));
  assert.deepEqual(flown.at(-1),['frame',1,2.2],'the aircraft with the new task');
  studio.followed='lead1';go(status(2),status(1));studio.followed=null;
  studio.userCameraAt=performance.now();go(status(1),status(2));studio.userCameraAt=-Infinity;
  studio.autoCamera=false;go(status(2),status(1));studio.autoCamera=true;
  assert.equal(flown.length,3,'a followed aircraft, a person who just moved the map, the switch off: the view stays');
  go(status(1),{...status(2),run:{state:'finished',revision:4,simTimeS:900}});
  assert.deepEqual(flown.at(-1),['frame',4,2.4],'the end flies out to the whole scenario');
});

test('notices are the run\'s own short words, each once',()=>{
  const before={events:[{t:10,text:'까치 1 재밍 시작'}]},after={events:[{t:10,text:'까치 1 재밍 시작'},{t:12,text:'매 12 링크 끊김'},{t:12,text:''}]};
  assert.deepEqual(newEvents(before,after),['매 12 링크 끊김']);
  assert.deepEqual(newEvents(after,after),[]);
});

test('the pointer card: an aircraft\'s height, task and jamming; a site\'s reach and estimate',()=>{
  const status={aircraft:[lead,wing],threats:[radar],targets:[{id:'t1',name:'이동식 발사대',state:'assigned',assignedTo:'w11'}]};
  const plane=hoverLines(status,{kind:'aircraft',id:'w11'},null);
  assert.equal(plane[0][0],'매 11');assert.equal(plane[0][1],'무인 편대기');
  assert.ok(plane.some(line=>line[0]==='링크 끊김 · GPS 재밍 · 위치 오차 85 m'));
  assert.equal(plane.at(-1)[0],'누르면 따라가기');
  assert.equal(hoverLines(status,{kind:'aircraft',id:'w11'},'w11').at(-1)[0],'누르면 따라가기 해제');
  const site=hoverLines(status,{kind:'threat',id:'s1'});
  assert.deepEqual(site.map(line=>line[0]),['방공기지 A형','탐지거리 11.0 km · 재밍 방향 3.3 km','교전 범위 25.0 km','추정 위치 오차 104 m','누르면 가까이 보기']);
  assert.deepEqual(hoverLines(status,{kind:'target',id:'t1'}).map(line=>line[0]),['이동식 발사대','할당 매 11','누르면 가까이 보기']);
  assert.equal(hoverLines(status,{kind:'threat',id:'none'}),null);
  assert.equal(scenarioPoints(status).length,3,'a target without a position is not framed');
});

test('the map\'s geometry: bearings, distances, and a jammer\'s beam reaching just past what it jams',()=>{
  const [lon,lat]=destination(38,127.6,90,10000);
  assert.ok(Math.abs(distanceM({latitude:38,longitude:127.6},{latitude:lat,longitude:lon})-10000)<1);
  assert.ok(Math.abs(bearingDeg({latitude:38,longitude:127.6},{latitude:lat,longitude:lon})-90)<.01);
  const ew={id:'j1',kind:'radar',side:'blue',latitude:38.1,longitude:127.9,targetID:'s1'};
  const status={threats:[radar]};
  assert.equal(jammed(ew,status),radar);
  assert.ok(Math.abs(beamReach(ew,status)-distanceM(ew,radar)*1.08)<1e-6);
  assert.equal(beamReach({kind:'gnss',radiusM:15000},status),15000);
  assert.deepEqual(Object.keys(AIR_MODELS).sort(),['bandit_fighter','ew_uav','kf21','lowus','swarm_drone']);
  assert.ok(Object.values(AIR_MODELS).every(spec=>spec.uri.startsWith('/visual-assets/aircraft/military/')));
});

test('presses made while a scenario is read in wait their turn, and none is lost',async()=>{
  const studio=new AirTeamingStudio({document:{},host:{}});
  const asked=[];let release;
  studio.request=path=>{asked.push(path.split('/').at(-1));
    return path.endsWith('/load')?new Promise(resolve=>{release=()=>resolve({run:{}});}):Promise.resolve({run:{}});};
  studio.render=()=>{};studio.poll=()=>{};
  const presses=[studio.control('load','air_defense_breakthrough'),studio.control('speed',10),studio.control('play')];
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(asked,['load'],'the next press waits for the scenario');
  release();
  assert.deepEqual(await Promise.all(presses),[true,true,true]);
  assert.deepEqual(asked,['load','speed','play']);
});

test('the page is wired: the studio entry, the solution mode, the API, and no log on screen',()=>{
  const app=read('user_application/web/app.js'),studio=read('user_application/web/domains/mumt/air/air_studio.js');
  assert.match(app,/mumt_air:\(\)=>import\('\.\/domains\/mumt\/air\/air_studio\.js'\)/);
  assert.match(app,/new AirTeamingStudio\(\{document,window,host\}\)\.start\(\)/);
  const solution=JSON.parse(read('user_application/solutions/mumt/air_teaming/solution.json'));
  assert.equal(solution.domain,'mumt');
  assert.ok(solution.stages.flatMap(stage=>stage.items).some(item=>item.opens==='mumt_air'));
  for(const path of ['/api/mumt/air','/api/mumt/air/scenarios'])assert.ok(studio.includes(`'${path}'`),path);
  assert.doesNotMatch(studio,/console\.log|class:'[^']*log/,'no log panel and no console noise');
  assert.match(studio,/visibilitychange/);assert.match(studio,/this\.document\.hidden/);
  // Each switch in the 시각화 tool is a layer the map knows.
  const layer=read('digital_twin/visualization/web/mumt_air_layer.js');
  const known=layer.match(/this\.layers=\{([^}]*)\}/)[1].split(',').map(entry=>entry.split(':')[0].trim());
  assert.deepEqual(AIR_LAYERS.map(([key])=>key).sort(),known.sort());
});
