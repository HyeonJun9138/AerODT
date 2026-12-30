import test from 'node:test';
import assert from 'node:assert/strict';
import {TerminalVisits, displayedRows, occupants, singleSchedule, visitAt, visitWindow, watchDay}
  from '../../../solutions/aam/integrated_operations/ui/operations/terminal_visits.js';
import {messages} from '../../../visualization/web/terminal_walk/board.js';
import {PortBoard} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/port_board.js';
import {bindFlightTerminal,terminalRow} from '../../../solutions/aam/flight_simulation/ui/flight_terminal.js';
import {RunningPanel} from '../../../solutions/aam/integrated_operations/ui/operations/running_panel.js';
import {FlightStrip} from '../../../platform/web/shell/flight_strip.js';
import {pageDocument,settle} from './page_dom.mjs';
import {miniEvent} from './shell_dom.mjs';

const flight={id:'F_C',aircraft:'A3',seats:4,passengers:3,asset:'kp2a',origin:'VP1',destination:'VP2',
  scheduled:24300,gather_s:24300,boarding_s:24502.4,departure:24530,takeoff:24593,arrival:24978.4,
  in_block:25053.4,planned_landing:25500,departure_stand:'G2',stand:'G3',first_pose:[127,37,90],
  stand_pose:[127.05,37.05,-89]};
const day=()=>({start:23400,playback_seconds:86400,ports:{VP1:{name:'A'},VP2:{name:'B'}},flights:[{...flight}]});
const movement={flight_id:'F_C',aircraft_id:'A3',direction:'departure',gate:'G2',time_s:24300,passengers:3,status:'scheduled'};
const record=()=>({tracks:[],walks:[],actions:['walk','queue','id','screen','sit','shop','lift','gone'],
  lanes:1,id_s:9,screen_s:15,threshold:.66,weights:[.5,.3,.2]});
const tick=async(feed,now)=>{feed.tick(now);if(feed.pending)await feed.pending;feed.tick(now+1);};

test('a replay uses manifest figures, with an explicit capacity estimate only for old recordings',()=>{
  const d=day();
  const schedule=watchDay(d,'VP1');
  const active=visitWindow(schedule,24000);
  assert.deepEqual(active.rows[0].pose,[127,37,90]);
  assert.equal(active.rows[0].passengers,3);
  assert.equal(active.rows[0].boarding_s,24502.4);
  assert.equal(active.rows[0].gather_s,24300);
  assert.equal(active.estimate,false);
  delete d.flights[0].passengers;
  const legacy=visitWindow(watchDay(d,'VP1'),24000);
  assert.equal(legacy.rows[0].passengers,4);
  assert.equal(legacy.estimate,true);
  assert.deepEqual(visitWindow({movements:[{...movement,seats:4,passengers:null}]},24000).rows,[]);
  for(const entry of [{...movement,status:'cancelled'},{...movement,passengers:0},
      {...movement,direction:'arrival',ata_s:null},{...movement,time_s:48922}]){
    assert.equal(visitWindow({movements:[entry]},24300).rows.length,0);
  }
});

test('neither gate assignment nor actual times leak into an earlier board',()=>{
  const d=day(),schedule=watchDay(d,'VP2');
  const at=t=>displayedRows(schedule.movements,t)[0];
  assert.equal(at(23500).gate,null);
  assert.equal(at(24593).status,'enroute');
  assert.equal(at(24978.4).gate,'G3');
  assert.equal(at(24978.4).status,'landed');
  assert.equal(at(25054).status,'arrived');
  assert.equal(at(25054).actual,25053.4);
  const out=watchDay(d,'VP1');
  assert.equal(displayedRows(out.movements,24479)[0].delay,0);
  assert.equal(displayedRows(out.movements,24480)[0].status,'late');
  assert.equal(displayedRows(out.movements,24532)[0].delay,4);
  assert.equal(displayedRows(out.movements,24711).length,0);
  assert.equal(displayedRows([{...movement,status:'cancelled'}],24301)[0].delay,0);
});

test('waiting, facilities and a queue use operating seconds, including backwards seeks',()=>{
  const result=record();
  const walker={flight:'A',gate:'G5',number:0,track:[10,2,3,0,90,12,4,3,1,0,45,4,3,3,0,60,4,3,5,0,80,4,3,4,0,99,4,3,7,0]};
  result.tracks=[walker];
  assert.equal(visitAt(walker,result.actions,9),null);
  assert.deepEqual(visitAt(walker,result.actions,11).at,[3,3]);
  assert.equal(occupants(result,45).screening,1);
  assert.equal(occupants(result,60).visiting,1);
  assert.equal(occupants(result,92).waitingByGate.G5,1);
  assert.equal(occupants(result,99).occupied,0);
  assert.equal(occupants(result,36).longest,24);
  result.tracks.push({...walker,number:1},{...walker,number:2});
  assert.equal(occupants(result,36).congested,true);
  assert.equal(occupants(result,12).congested,true);
  assert.equal(occupants(result,80).congested,false);
});

test('an actual delayed dispatch holds people on deck, then reports them in the cabin, with seek and pause',async()=>{
  const w={day:day(),time:23701,clock:{speed:15},move(d,s){this.time+=d;this.clock.speed=s;},sync(){this.clock.live=true;}};
  let calls=0,changes=0;
  const deck={setTerminalWalks(rows,time,cabins){changes++;Object.assign(this,{walks:rows,time,cabins});}};
  const project=async(id,rows)=>{
    calls++;
    return {...record(),walks:rows.map(m=>({flight:m.flight_id,gate:m.gate,start_s:m.boarding_s,gather_s:m.gather_s,
      walk:{count:m.passengers,duration_s:27.2,lounge:{gather:[{appear_s:-600}]}}}))};
  };
  const f=new TerminalVisits({id:'VP1',watch:()=>w,project,deck});
  await tick(f,0);
  assert.equal(deck.walks[0].phase,'gathering');
  assert.equal(deck.walks[0].elapsed_s,-599);
  await f.transport(0);
  await tick(f,5000);
  assert.equal(changes,1);
  await f.transport(100);
  await tick(f,6000);
  assert.equal(f.rate,100);
  w.time=24502;await tick(f,7000);
  assert.equal(deck.walks[0].elapsed_s,-.5);
  assert.equal(f.board()[0].status,'late');
  assert.equal(f.journey('F_C',f.snapshot()).aboard,0);
  w.time=24526;await tick(f,8000);
  deck.walks[0].on_board=2;
  assert.equal(f.journey('F_C',f.snapshot()).aboard,2);
  assert.equal(f.board()[0].status,'boarding');
  assert.equal(f.board()[0].delay,4);
  w.time=24529.9;await tick(f,8001);
  assert.equal(deck.cabins[0].on_board,3);
  w.time=24532;await tick(f,9000);
  assert.deepEqual(deck.walks,[]);
  assert.equal(deck.cabins[0].on_board,3);
  assert.equal(f.journey('F_C',f.snapshot()).delay,4);
  assert.equal(f.journey('F_C',f.snapshot()).done,true);
  f.seek(-1000);await tick(f,10000);
  assert.deepEqual(deck.walks,[]);assert.deepEqual(deck.cabins,[]);
  assert.equal(calls,1);
  f.destroy();assert.equal(deck.walks,null);
});

test('night shows the upcoming service and fills the same terminal before the watch loop restarts',async()=>{
  const w={day:day(),time:101000,clock:{speed:1}};
  const windows=[];
  const feed=new TerminalVisits({id:'VP1',watch:()=>w,project:async(_,rows)=>{windows.push(rows);return record();}});
  await tick(feed,0);
  assert.equal(feed.board()[0].nextService,true);
  assert.equal(feed.board()[0].actual,null);
  const selected=feed.journey('F_C',feed.snapshot(),true);
  assert.equal(selected.aboard,0);
  assert.equal(selected.upcoming,true);
  assert.equal(selected.done,false);
  assert.equal(messages(feed,(ko,en)=>en).departures[0].time,'06:45');
  assert.equal(windows.length,0);
  w.time=109600;await tick(feed,1000);
  assert.equal(windows[0][0].time_s,86400+flight.scheduled);
  assert.equal(feed.journey('F_C',feed.snapshot(),true).done,false);
  w.time=23401;await tick(feed,2000);
  assert.equal(windows[1][0].time_s,flight.scheduled);
  assert.equal(feed.board().length,1);
  feed.destroy();
});

test('the active scenario clock and real deck do not create another group at the late boarding time',async()=>{
  const actions=[];
  const scenario={isOpen:true,status:{scenario_id:'S',state:'paused',time_s:23730,epoch_time:100000,speed:1},
    playableSpeeds:()=>[1,2,4,6,8,10],clockMillis:()=>100000500,
    async setSpeed(rate){actions.push(rate);},play(){actions.push('play');},pause(){actions.push('pause');}};
  const deck={walkTime:23730,walks:[{vertiport:'VP1',flight_id:'F_C',phase:'gathering',elapsed_s:-570,stand:'G2'}]};
  const projections=[];
  const f=new TerminalVisits({id:'VP1',scenario:()=>scenario,deck,
    readSchedule:()=>({vertiport_id:'VP1',movements:[movement]}),
    project:async(_,rows)=>{projections.push(rows);return record();}});
  await tick(f,0);
  assert.equal(f.time,23730.5);
  assert.equal(f.rate,0);
  await f.transport(8);await f.transport(100);await f.transport(0);
  assert.deepEqual(actions,[8,'play','pause']);
  scenario.status.time_s=deck.walkTime=24502;
  deck.walks[0].elapsed_s=-.5;
  await tick(f,3100);
  assert.equal(projections.length,1);
  scenario.status.time_s=deck.walkTime=24504;
  Object.assign(deck.walks[0],{phase:'boarding',elapsed_s:1.6});
  await tick(f,6200);
  assert.equal(projections.at(-1)[0].gather_s,24300);
  assert.equal(projections.at(-1)[0].boarding_s,24502.4);
  assert.equal(f.board()[0].status,'boarding');
  f.destroy();
});

test('a previous schedule cannot repopulate the hall after a new plan opens or the visitor leaves',async()=>{
  let finish,aborted=false;
  const scenario={isOpen:true,status:{scenario_id:'A',time_s:23500}};
  const f=new TerminalVisits({id:'VP1',scenario:()=>scenario,readSchedule:(_,signal)=>{
    if(scenario.status.scenario_id==='B')return {vertiport_id:'VP1',movements:[]};
    signal.addEventListener('abort',()=>aborted=true);
    return new Promise(resolve=>{finish=resolve;});
  },project:()=>{throw Error('stale projection');}});
  f.tick(0);await Promise.resolve();
  const old=f.pending;scenario.status.scenario_id='B';
  await tick(f,100);
  assert.ok(aborted);
  finish({vertiport_id:'VP1',movements:[movement]});await old;
  assert.equal(f.state,'ready');assert.deepEqual(f.board(),[]);
  f.destroy();assert.equal(f.result,null);
});

test('the single-flight replay uses the real gate, passenger count, and ground interval',()=>{
  const plan={departure:{vertiport:'VP1',gate:'G1'},arrival:{vertiport:'VP2',gate:'G3'},
    vehicle:{id:'KP',passengers:2,capacity:4},legs:[{stage:'charge',start_s:880}],
    boarding:{duration_s:25},alighting:{duration_s:14,lounge:{duration_s:11}}};
  const out=singleSchedule(plan,'VP1').movements[0],inbound=singleSchedule(plan,'VP2').movements[0];
  assert.equal(out.atd_s,25);assert.equal(out.gate,'G1');assert.equal(out.passengers,2);
  assert.equal(inbound.gate,'G3');assert.equal(inbound.unloaded_s,905);
  assert.deepEqual(singleSchedule(plan,'VP3').movements,[]);
});

test('a paused single replay reads seat entry from its own clock, independent of the fleet clock',async()=>{
  const {ScenarioPassengerLayer}=await import('../../../visualization/web/scenario_passengers.js');
  const plan={departure:{vertiport:'VP1',gate:'G1'},arrival:{vertiport:'VP2',gate:'G2'},
    vehicle:{id:'U',passengers:2,capacity:4},totals:{duration_s:600},
    boarding:{release_s:[2,6],enter_s:2,walk_s:10,duration_s:21}};
  const single={displayedPlan:plan,time:15,timer:null,recorded:[{}],speed:4};
  const deck={aboardAt:ScenarioPassengerLayer.prototype.aboardAt,
    carriedSeconds:()=>assert.fail('the scenario clock is independent')};
  const f=new TerminalVisits({id:'VP1',single:()=>single,deck,project:async()=>record()});
  await tick(f,0);
  assert.equal(f.rate,0);assert.equal(f.journey('U').aboard,1);
  single.time=19;await tick(f,400);
  assert.equal(f.journey('U').aboard,2);
  single.time=8;await tick(f,800);
  assert.equal(f.journey('U').aboard,0);
  f.destroy();
});

test('the terminal hides overhead map marks but keeps ground activity and restores personal settings',async()=>{
  const {LiveGlobe}=await import('../../../visualization/web/globe.js');
  const settings=[],port={setDisplay:s=>settings.push(s)};
  const globe={vertiports:port,viewer:{scene:{requestRender(){}}}};
  const apply=patch=>LiveGlobe.prototype.setUamDisplay.call(globe,patch);
  apply({portLabels:false,labels:true,routes:true,status:true});
  globe.terminalWalk={active:true};
  apply({});
  const indoors=settings.at(-1);
  assert.ok(!indoors.routes&&!indoors.status&&!indoors.labels&&!indoors.portLabels&&!indoors.paths);
  assert.ok(indoors.ports&&indoors.aircraft&&indoors.passengers);
  apply({routeLabels:false});
  globe.terminalWalk=null;
  apply({});
  const restored=settings.at(-1);
  assert.ok(restored.routes&&restored.status&&restored.labels&&restored.paths);
  assert.ok(!restored.portLabels&&!restored.routeLabels);
});

test('a flight still missing a stand keeps its party during a long delay, releasing it on cancellation',()=>{
  const schedule={movements:[{...movement,gate:null,status:'late'}]};
  assert.equal(visitWindow(schedule,30500).rows[0].passengers,3);
  schedule.movements[0].status='cancelled';
  assert.equal(visitWindow(schedule,30500).rows.length,0);
});

test('the first-entry control takes the selected party to the first traveller, even over the service wrap',async()=>{
  const w={day:day(),time:24000,clock:{speed:0},move(delta){this.time+=delta;}};
  const f=new TerminalVisits({id:'VP1',watch:()=>w,project:async(_,rows)=>{
    const due=rows[0].time_s;
    return {...record(),tracks:[600,1350,800].map((lead,i)=>({
      number:i,inbound:false,gate:'G2',flight:'F_C',track:[due-lead,0,1,1,0,due,0,1,7,0]}))};
  }});
  await tick(f,0);
  const first=f.journey('F_C',f.snapshot()).firstVisit;
  assert.equal(first,flight.scheduled-1350);
  w.time=first+86400;await tick(f,1000);
  const current=f.journey('F_C',f.snapshot());
  assert.equal(current.indoor,1);
  assert.equal(current.done,false);
  assert.equal(current.firstVisit,w.time);
  f.destroy();
});

// ---- the ways in: the card of a vertiport, the menu 시점 of a flight room, the word over the strip
const inside={layout:{terminal:{plan:{}}}};

test('the card of a vertiport has one way in, where there is an interior, and says why it is off',async()=>{
  const board=new PortBoard(pageDocument());
  board.set({id:'VP1',name:'잠실',record:null,visit:null});
  assert.equal(board.visit.hidden,true);
  let opened=0,ready;
  const visit=()=>{opened++;return new Promise(resolve=>{ready=resolve;});};
  board.set({id:'VP1',name:'잠실',record:null,visit,visitHeld:''});
  assert.equal(board.visit.hidden,false);
  assert.equal(board.visit.textContent,'실내 보기');
  board.visit.onclick();board.visit.onclick();
  assert.equal(opened,1);
  assert.equal(board.visit.getAttribute('aria-busy'),'true');
  ready();await settle();
  assert.equal(board.visit.getAttribute('aria-busy'),null);
  board.set({id:'VP1',name:'잠실',record:null,visit,visitHeld:'녹화 중'});
  board.visit.onclick();
  assert.equal(opened,1);
  assert.equal(board.visit.title,'녹화 중');
});

test('the panel of a running day hands the same way in to that card',()=>{
  const visited=[],cards=[];
  const panel={chosen:{port:'VP1',record:{name:'잠실',...inside}},boardName:'VP1',ask:()=>null,api:{},status:{time_s:0},
    portName:()=>'잠실',board:{set:card=>cards.push(card)},visit:id=>visited.push(id),visitHeld:()=>'직접 조종 중'};
  RunningPanel.prototype.paintBoard.call(panel);
  cards[0].visit();
  assert.deepEqual([visited,cards[0].name,cards[0].visitHeld],[['VP1'],'잠실','직접 조종 중']);
  panel.chosen.record={name:'잠실',layout:{}};
  RunningPanel.prototype.paintBoard.call(panel);
  assert.equal(cards[1].visit,null);
});

test('a flight room offers the interior only beside a vertiport that has one',()=>{
  const records=new Map([['VP1',inside],['VP2',{layout:{}}]]);
  let near={id:'VP1',distance:200};
  const ports={nearest:()=>near,layers:[{records,deckTop:()=>30}]};
  const studio={text:ko=>ko,media:{},sight:{},running:true,scene:{vertiports:ports,map:{camera:{}}}};
  assert.deepEqual([terminalRow(studio).label,terminalRow(studio).icon,terminalRow(studio).disabled],['실내 보기','building',false]);
  studio.media.recorder={};
  assert.equal(terminalRow(studio).reason,'녹화 중');
  for(const other of [null,{id:'VP1',distance:4000},{id:'VP2',distance:200}]){near=other;assert.equal(terminalRow(studio),null);}
});

test('a press on a deck offers its interior although the room keeps presses from the canvas',()=>{
  const document=pageDocument(),field=document.createElement('div'),canvas=document.createElement('canvas');
  field.append(canvas);canvas.getBoundingClientRect=()=>({left:0,top:0});
  // As bindViewInput does it: the field takes the press on its way down.
  for(const type of ['pointerdown','pointerup'])field.addEventListener(type,event=>event.stopPropagation(),{capture:true});
  const layer={records:new Map([['VP1',{id:'VP1',...inside}]]),deckTop:()=>30,floorUnder:()=>({id:'VP1'}),pick:()=>null};
  const offers=[];let withdrawn=0;
  const studio={text:ko=>ko,label:()=>'잠실',media:{},sight:{},running:true,view:'chase',panel:{map:field},
    offer:(name,action)=>{offers.push([name,action.label]);return ()=>withdrawn++;},
    scene:{C:{Cartesian2:class{}},vertiports:{layers:[layer]},map:{canvas,camera:{getPickRay:()=>({})},scene:{pick:()=>null}}}};
  bindFlightTerminal(studio,new AbortController().signal);
  const at=(type,x)=>canvas.dispatchEvent(miniEvent(type,{pointerId:1,isPrimary:true,button:0,clientX:x,clientY:9}));
  at('pointerdown',9);at('pointerup',9);
  assert.deepEqual(offers,[['잠실','실내 보기']]);
  at('pointerdown',9);at('pointerup',80);
  assert.equal(offers.length,1);
  assert.equal(withdrawn,1);
  studio.view='pilot';at('pointerdown',9);at('pointerup',9);
  assert.equal(offers.length,1);
});

test('the word over the strip can carry one button, and loses it with the next word',()=>{
  const document=pageDocument(),strip=new FlightStrip(document,document.createElement('div'));
  let pressed=0;
  const action={label:'실내 보기',icon:'building',press:()=>pressed++};
  strip.word('잠실',{action});strip.word('잠실',{action});
  const buttons=strip.wordNode.querySelectorAll('button');
  assert.equal(buttons.length,1);
  buttons[0].onclick();
  assert.equal(pressed,1);
  strip.word('일시정지');
  assert.equal(strip.wordNode.querySelectorAll('button').length,0);
  assert.equal(strip.wordNode.textContent,'일시정지');
});
