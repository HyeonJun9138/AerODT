import test from 'node:test';
import assert from 'node:assert/strict';
import {fakeDocument} from './fake_dom.mjs';
import {SCENE_WEATHER,SCENE_TIMES,SCENE_SEASONS,SCENE_STYLES,lookParameters,sceneLook,skyConditions} from '../../../visualization/web/scene_look.js';
import {sceneLookSetting,observedWeather} from '../../../platform/web/scene_look_settings.js';
import {watchSnapshot,watchSchedule,watchSky,watchStart,watchDeck,aircraftState,WATCH_WEATHER_KEYS} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/watch_projection.js';
import {ViewSettings} from '../../../platform/web/view_settings.js';
import {hourLook,OperationsWatch} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/operations_watch.js';
import {cityLabelPosition} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/watch_overview.js';
import {phaseWord} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/watch_words.js';
import {minutesLeft,WatchSide} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/watch_side.js';
import {busiestHour,softCurve} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/day_strip.js';
import {departureBoard,flightProgress,portBoard} from '../../../solutions/aam/integrated_operations/ui/integrated_operations/watch_schedule.js';
import {WatchClock,WatchSlices,clockText,projectTrack,trafficAt,parkedAt,totalsAt,regionalDay}
  from '../../../solutions/aam/integrated_operations/ui/integrated_operations/watch_day.js';
import {uamPhaseName} from '../../../visualization/web/entity_labels.js';
import {requiresSharedGlobe,parseRoute} from '../../../platform/web/shell/route.js';

// The parts of the page around the map that a test of the day alone does not need.
const bare=(weather=()=>{})=>({regionCounts:{},regions:{root:{},set(){}},curve:{setDay(){}},paintCard(){},paintSide(){},paintBar(){},
  side:{stamps:{},view:'now',tab:'now',show(){}},overview:{counts(){},weather}});
test('the watch bar explains a long view change until the map opens, while a lost feed takes priority',()=>{
  const watch=new OperationsWatch({clock:{live:true},globe:{},t:ko=>ko});
  assert.equal(watch.clockLabel(),'실시간');
  watch.globe.watchPreparation='watch-aircraft';
  assert.equal(watch.clockLabel(),'기체 준비 중');
  watch.waiting='lost';
  assert.equal(watch.clockLabel(),'재연결 중');
  watch.waiting='';watch.t=(ko,en)=>en;watch.globe.watchPreparation='watch-map';
  assert.equal(watch.clockLabel(),'Loading map');
  watch.globe.watchPreparation='';watch.clock.live=false;
  assert.equal(watch.clockLabel(),'Replay');
});

test('the watch bar keeps view progress, reconnect and the idle clock distinct',()=>{
  const globe={watchPreparation:'watch-aircraft',watchProgress:.5};
  const watch=new OperationsWatch({clock:{live:true},document:fakeDocument,globe,t:(ko,en)=>en});
  watch.buildBar();watch.stateTime.toggleAttribute=()=>{};watch.paintState();
  const line=watch.stateNode.querySelector('[role=progressbar]');
  assert.equal(line.hidden,false);
  assert.equal(line.getAttribute('aria-label'),'Loading aircraft');
  assert.equal(line.getAttribute('aria-valuenow'),'50');
  globe.watchPreparation='watch-surroundings';
  watch.paintState();assert.equal(line.getAttribute('aria-label'),'Loading surroundings');
  globe.watchTiles=31;
  globe.sceneAtmosphere={preparingCity:true};
  watch.paintState();assert.equal(watch.stateChip.textContent,'31 tiles loaded');
  watch.t=ko=>ko;
  assert.equal(watch.clockLabel(),'타일 31개 수신');
  watch.t=(ko,en)=>en;
  watch.waiting='lost';watch.paintState();
  assert.equal(line.getAttribute('aria-label'),'Reconnecting');
  assert.equal(line.getAttribute('aria-valuenow'),null);
  watch.waiting='';globe.watchPreparation='';watch.paintState();
  assert.equal(line.hidden,false);
  assert.equal(line.getAttribute('aria-label'),'Preparing city effects');
  assert.equal(line.getAttribute('aria-valuenow'),null);
  assert.equal(watch.stateChip.dataset.tone,'ok','the phone keeps showing the live clock');
  watch.t=ko=>ko;watch.paintState();
  assert.equal(line.getAttribute('aria-label'),'도시 효과 준비 중');
  globe.sceneAtmosphere.preparingCity=false;
  watch.t=(ko,en)=>en;watch.paintState();
  assert.equal(line.hidden,true);
  assert.equal(watch.stateChip.textContent,'Live');
  assert.equal(watch.stateNode.title,'Korea Standard Time');
  const title=watch.stateNode.title;
  Object.defineProperty(watch.stateNode,'title',{get:()=>title,set(){assert.fail('an unchanged clock needs no title write');}});
  watch.paintState();
});

test('refreshing a fleet keeps the button being touched, updates rows and removes old flights',()=>{
  const fleetList=fakeDocument.createElement('div'),picked=[];
  const side=Object.assign(Object.create(WatchSide.prototype),{document:fakeDocument,query:{value:''},
    fleetList,stamps:{},onAircraft:id=>picked.push(id),say:(ko,en)=>en,english:true});
  const aircraft=id=>({flight:{id:'F'+id,aircraft:id,origin:'a',destination:'b',planned_landing:600},phase:'cruise'});
  const a=aircraft('A'),b=aircraft('B'),rows=[a,b];
  const show=(time=0)=>side.paintFleet({area:{ports:{a:{name:'Start'},b:{name:'End'}}},rows,parked:[],time,chosen:'A'});
  show();
  const [first,second]=fleetList.children;
  b.phase='landing';show(60);
  assert.equal(fleetList.children[0],first);
  assert.equal(fleetList.children[1],second);
  assert.match(first.textContent,/9 min/);
  assert.match(second.textContent,/Land/i);
  first.onclick();assert.deepEqual(picked,['A']);
  rows.shift();show(120);
  assert.equal(fleetList.children.length,1);
  assert.equal(fleetList.firstChild,second);
  side.query.value='no such aircraft';show(180);
  assert.equal(fleetList.querySelector('button'),null);
  side.query.value='';show(180);
  assert.ok(fleetList.querySelector('button'));
});

test('country labels keep the map controls clear only where their heights overlap',()=>{
  const box={left:60,top:52,width:807,height:617};
  const camera={left:807,top:390,bottom:647,width:38,height:257};
  const ports={left:542,right:583,cy:380};
  const place=(points,limit=box.width,nav=camera)=>cityLabelPosition(points,160,72,box,limit,nav);
  assert.deepEqual(place(ports),{side:'left',x:364,y:344});
  assert.deepEqual(place({...ports,cy:100}),{side:'right',x:601,y:64});
  assert.equal(place(ports,1220,{...camera,left:1220}).side,'right');
  assert.equal(place(ports,box.width,{...camera,width:0}).side,'right');
  assert.equal(place(ports,700,null).side,'left');
  assert.equal(place({left:130,right:168,cy:380},290).x,124);
});

test('a spectator uses server KST over midnight and restarts the day at 06:30, independent of local seeking',()=>{
  const start=23400,server=Date.parse('2026-12-17T06:29:59+09:00'),client=server+200000;
  const a=new WatchClock(start),b=new WatchClock(start);
  for(const c of [a,b])c.calibrate(server,client-80,client+80);
  assert.equal(a.seconds(client),109799);
  assert.equal(a.date(client).getTime(),server);
  a.move(start+400,60,client);
  assert.equal(a.seconds(client+1000),start+460);
  assert.equal(b.seconds(client+1000),start);
  a.move(86400,0,client+1500);
  assert.equal(clockText(a.seconds(client+2000)),'00:00:00');
  a.sync();
  assert.equal(a.seconds(client+2000),b.seconds(client+2000));
  assert.equal(a.speed,1);
  assert.equal(requiresSharedGlobe(parseRoute('#/uam/design_analysis/operations_watch')),true);
});

test('a manual replay can reach actual late parking past the next live service day',async()=>{
  const start=23400,clock=new WatchClock(start,87000),now=0;
  clock.move(start+86399,1,now);
  assert.equal(clock.seconds(2000),start+86401);
  clock.move(start+86811,0,2000);
  assert.equal(clock.seconds(4000),start+86811);
  const keys=[];
  const slices=new WatchSlices({start,step:300,playback_seconds:87000,last_in_block:start+86810},
    async key=>{keys.push(key);return {};});
  slices.at(start+86399,0);await Promise.resolve();slices.at(start+86399,1);
  assert.deepEqual(keys,[287,288]);
  clock.sync();
  const tomorrow=(start+86401-9*3600)*1000;
  assert.equal(clock.seconds(tomorrow),start+1);
  assert.equal(clock.serviceDay(tomorrow),1);
});

test('a watch track eases into a stop without drifting past a deck or swinging the nose through north',()=>{
  const p=[[100,1270000100,375000000,110,3580,20,982,0],[110,1270000000,375000000,100,0,0,980,0],
    [120,1270000000,375000000,100,0,0,980,0],[130,1270000020,375000000,110,3590,10,979,0]];
  const stop=projectTrack(p,11),near=projectTrack(p,10.99);
  assert.ok(near.alt>=10 && near.alt-10<.001);
  assert.ok(near.lon>=127 && near.lon-127<1e-8);
  assert.ok(near.hdg>359.99);
  for(let j=0;j<20;++j){
    const x=projectTrack(p,11+j*.05);
    assert.deepEqual([x.alt,x.lon,x.hdg],[stop.alt,stop.lon,stop.hdg]);
  }
});

test('interpolated pose crosses north by the short arc and expires in a gap',()=>{
  const p=[[100,1270000000,375000000,1000,3590,20,982,2],[110,1270010000,375000000,1100,10,30,980,3]];
  const current=projectTrack(p,10.5);
  assert.equal(current.hdg,0);assert.equal(current.lon,127.0005);assert.equal(current.alt,105);
  assert.equal(projectTrack(p,9.9),null);assert.equal(projectTrack(p,14),null);
  const day={flights:[{id:'one'}],phases:['gate_out','takeoff','climb','cruise']};
  assert.equal(trafficAt(day,{0:p},10.5)[0].phase,'climb');
  assert.equal(trafficAt(day,{0:p},11)[0].flight.id,'one');
});

test('recorded attitude, zero rotor and carrier pose survive interpolation and assignment changes',()=>{
  const carrier={phase:'approach',equipment:'K1',grip:0,lift_m:0,north_m:1,east_m:3,travel_m:1,heading_deg:359};
  const p=(time,pose)=>[time,1270000000,375000000,1000,0,110,950,2,pose];
  const a=p(200,{rotor_radps:0,tilt_deg:0,pitch_deg:2,roll_deg:-8,skid_carrier:carrier});
  const b=p(210,{rotor_radps:220,tilt_deg:40,pitch_deg:6,roll_deg:8,skid_carrier:{...carrier,north_m:5,heading_deg:1}});
  const mid=projectTrack([a,b],20.5).pose;
  assert.deepEqual([mid.rotor_radps,mid.tilt_deg,mid.pitch_deg,mid.roll_deg],[110,20,4,0]);
  assert.equal(mid.skid_carrier.north_m,3);assert.equal(mid.skid_carrier.heading_deg%360,0);
  assert.equal(projectTrack([a,b],20).pose.rotor_radps,0);
  b[8].skid_carrier.equipment='K2';
  assert.equal(projectTrack([a,b],20.5).pose.skid_carrier.north_m,1);
  assert.equal(projectTrack([p(200,{skid_carrier:null})],20).pose.skid_carrier,null);
});

test('progress uses only logged departures and touchdowns so far and never invents delays',()=>{
  const day={flights:[
    {origin:'A',destination:'B',departure:400,arrival:500,delay:350},
    {origin:'B',destination:'A',departure:500,arrival:800,delay:-30},
    {origin:'B',destination:'A',departure:null,arrival:null,delay:null}]};
  assert.equal(totalsAt(day,499).onTimePct,null);
  assert.deepEqual(totalsAt(day,500),{departures:2,arrivals:1,delayMinutes:350/60,onTimePct:0,ports:[['B',2],['A',1]]});
  assert.equal(totalsAt(day,800).onTimePct,50);
});

test('prefetch at day end wraps, a jump drops both prior chunks and close aborts pending reads',async()=>{
  const reads=[];
  const slices=new WatchSlices({start:0,step:300},async (key,signal)=>{reads.push({key,signal});return {};});
  slices.at(86399,0);await Promise.resolve();slices.at(86399,0);
  assert.deepEqual(reads.map(r=>r.key),[287,0]);
  slices.at(612,0);
  assert.ok(reads[0].signal.aborted&&reads[1].signal.aborted);
  assert.equal(slices.slots.size,1);
  slices.close();assert.equal(reads[2].signal.aborted,true);
});

const flight={id:'F1',aircraft:'UAM11',origin:'A',destination:'B',seats:6,scheduled:400,
  planned_landing:500,departure:403,takeoff:420,arrival:505,in_block:516,stand:'G4'};
const day={flights:[flight],models:{6:'kp2a'}};
test('last arrival stays active until the stand, then only its parked pose remains until release',()=>{
  const trip={...flight,stand_pose:[127,37,90],released_at:600};
  const daily={...day,ports:{B:{deck_m:25}},flights:[trip],last_in_block:516,phases:['gate_in'],start:0,step:300};
  const points={0:[[5150,1270000000,370000000,250,900,5,500,0]]};
  assert.equal(trafficAt(daily,points,515.5).length,1);
  assert.equal(trafficAt(daily,points,516).length,0);
  assert.equal(departureBoard(daily,515).nextDay,false);
  assert.equal(departureBoard(daily,516).nextDay,true);
  assert.equal(parkedAt(daily,515,[]).length,0);
  const parked=parkedAt(daily,516,[]);
  assert.equal(parked.length,1);
  assert.equal(aircraftState(daily,parked[0]).flight_id,null);
  assert.equal(aircraftState(daily,parked[0]).airborne,false);
  assert.equal(aircraftState(daily,parked[0]).vertiport,'B');
  assert.equal(parkedAt(daily,550,[{flight:trip}]).length,0);
  assert.equal(parkedAt(daily,600,[]).length,0);
  assert.equal(watchDeck(daily,'B',600,[]).standing.length,0);
  const reads=[],slices=new WatchSlices(daily,async i=>{reads.push(i);return {};});
  assert.deepEqual(slices.at(80000,0).rows,{});
  assert.deepEqual(reads,[]);
  slices.at(86399,0);
  assert.deepEqual(reads,[0]);
});

test('before its first flight of the day an aircraft stands where that flight begins',()=>{
  // Until 2026-12-29 every deck was empty at the start of a day, and each aircraft came up on its stand with its first flight.
  const trip={...flight,departure_stand:'G2',stand_cleared:412,stand_pose:[127,37,90],released_at:600,first_pose:[126.9,37.5,45,95,340]};
  const daily={...day,ports:{A:{deck_m:30,lat:37.5,lon:126.9},B:{deck_m:25,lat:37,lon:127}},flights:[trip]};
  const at=(t,traffic=[])=>parkedAt(daily,t,traffic);
  const [stands]=at(0),state=aircraftState(daily,stands);
  assert.deepEqual([state.latitude,state.longitude,state.altitude_m,state.heading_deg,state.battery_pct],[37.5,126.9,30,45,95]);
  assert.deepEqual([state.flight_id,state.vertiport,state.stand,state.airborne],[null,'A','G2',false]);
  assert.equal(at(100)[0].flight,stands.flight,'the same one in every picture');
  assert.equal(trip.destination,'B','the flight itself is left as it is');
  assert.equal(at(339,[{flight:trip}]).length,0,'its own track comes first');
  assert.equal(at(340).length,0);assert.equal(at(520).length,1);
  const deck=(id,t)=>watchDeck(daily,id,t,[]).standing.map(r=>r.aircraft_id+' '+r.stand);
  assert.deepEqual(deck('A',0),['UAM11 G2']);assert.deepEqual(deck('A',411),['UAM11 G2']);
  assert.deepEqual(deck('A',412),[]);assert.deepEqual(deck('B',516),['UAM11 G4']);
  assert.equal(parkedAt({...daily,flights:[{...trip,first_pose:undefined}]},0,[]).length,0,'a day recorded before knows nothing of it');
});

test('watch battery follows the parked charging record through a seek and the next departure',()=>{
  const trip={...flight,stand_pose:[127,37,90],released_at:720,stand_energy:[
    [516,33,'connecting'],[546,33,'charging'],[606,39,'charging'],[690,45,'complete']]};
  const daily={...day,ports:{B:{deck_m:25}},flights:[trip]};
  const at=t=>parkedAt(daily,t,[])[0];
  const word=(t,english)=>phaseWord(at(t).phase,english,at(t).chargeState)+', '+Math.round(at(t).battery)+'%';
  assert.equal(word(700,true),'Charged, 45%');
  assert.equal(word(576,false),'충전 중, 36%');
  assert.equal(word(536,false),'충전 연결 중, 33%');
  assert.equal(aircraftState(daily,at(576)).battery_pct,36);
  assert.equal(aircraftState(daily,at(576)).energy.charge_state,'charging');
  assert.equal(at(720),undefined);
  // The words of the panel are those of the names on the map.
  for(const phase of ['parked','gate_out','takeoff','climb','cruise','hold','descent','landing','gate_in']){
    assert.equal(phaseWord(phase,false),uamPhaseName(phase));assert.match(phaseWord(phase,true),/^[A-Z]/);
  }
});

test('watch flight and history use recorded endpoint datums even without a ground sample in the current chunk',()=>{
  const area={...day,ports:{A:{lat:37.5,lon:127,deck_m:30},B:{lat:37,lon:128,deck_m:124.8}}};
  const row={flight,lat:37.5,lon:127,alt:30,ground:true,phase:'gate_out',index:0,points:[[4100,1270000000,375000000,300]]};
  const state=aircraftState(area,row);
  assert.deepEqual(state.surface_reference,{vertiport_id:'A',altitude_m:30,replay_radius_m:4000});
  assert.equal(state.altitude_m,30);
  row.phase='landing';row.ground=false;row.lon=128;row.lat=37;
  assert.deepEqual(aircraftState(area,row).surface_reference,{vertiport_id:'B',altitude_m:124.8,replay_radius_m:4000});
  const watch=new OperationsWatch({day:area,traffic:[row],time:410});
  assert.deepEqual(watch.track(flight.aircraft).surface_references,{
    origin:state.surface_reference,destination:aircraftState(area,row).surface_reference});
  area.ports.B={lat:37.5,lon:127.03,deck_m:124.8};
  const short=watch.track(flight.aircraft).surface_references;
  assert.ok(short.origin.replay_radius_m>1000&&short.origin.replay_radius_m<1300);
});
test('a ferry remains on the current day through taxi and closes only at the stand',()=>{
  const f={...flight,id:'FERRY-F1',ferry:true,scheduled:81000,arrival:82000,in_block:82100};
  const daily={ports:{A:{name:'강남'},B:{name:'사당'}},flights:[f]};
  assert.deepEqual(departureBoard(daily,82050,{query:'회송'}),{nextDay:false,rows:[f]});
  assert.equal(flightProgress(f,82050,false),'landed');
  assert.equal(flightProgress(f,82100,false),'parked');
  assert.equal(departureBoard(daily,82100).nextDay,true);
  assert.equal(flightProgress(f,82100,true),'planned');
});
test('an overnight schedule shows the next plan without recycling yesterday’s actuals',()=>{
  const first={...flight,scheduled:23460,departure:23485,arrival:24100,in_block:24200};
  const second={...first,id:'F2',origin:'B',destination:'A',scheduled:28900,departure:28920,arrival:30000,in_block:30100};
  const daily={ports:{A:{name:'울산역'},B:{name:'태화강역'}},flights:[second,first]};
  const night=departureBoard(daily,91000);
  assert.equal(night.nextDay,true);
  assert.deepEqual(night.rows,[first,second]);
  assert.equal(flightProgress(first,91000,night.nextDay),'planned');
  assert.equal(flightProgress(first,24150,false),'landed');
  assert.equal(flightProgress(first,91000,false),'parked');
  assert.equal(flightProgress(second,28901,false),'unconfirmed');
  assert.equal(flightProgress(second,28921,false),'departed');
  assert.equal(watchSchedule(daily,'A',91000).next_first_s,23460);
  assert.equal(watchSchedule(daily,'A',23400).next_first_s,null);
  assert.equal(departureBoard(daily,23400).nextDay,false);
  assert.deepEqual(departureBoard(daily,24100).rows,[second]);
  assert.deepEqual(departureBoard(daily,91000,{full:true,port:'A'}),{nextDay:false,rows:[first,second]});
  assert.deepEqual(departureBoard(daily,91000,{port:'B',hour:'6',query:'울산역'}).rows,[first]);
  assert.deepEqual(departureBoard(daily,91000,{query:'f2'}).rows,[second]);
  assert.deepEqual(departureBoard(daily,91000,{query:'unknown'}),{nextDay:false,rows:[]});
  assert.deepEqual(daily.flights,[second,first]);
});
test('both fleets share one clock and map, while the selected region scopes the charts and fleet',()=>{
  const combined={...day,start:0,phases:['gate_out','takeoff','climb','cruise'],ports:{A:{lon:127,lat:37.5},B:{lon:127.1,lat:37.55},
    C:{lon:129.1,lat:35.5},D:{lon:129.4,lat:35.55}},airborne:[2],
    regions:{seoul:{ports:['A','B'],airborne:[1]},ulsan:{ports:['C','D'],airborne:[1]}},
    flights:[{...flight,region:'seoul'},{...flight,id:'USN-F1',aircraft:'USN-UAM11',
      region:'ulsan',origin:'C',destination:'D',asset:'amvlab_evtol'}]};
  const points={0:[[4500,1270000000,375000000,2000,0,400,900,3]],1:[[4500,1292000000,355000000,2000,0,400,900,3]]};
  const traffic=trafficAt(combined,points,450);
  const views=[];
  const watch=new OperationsWatch({day:combined,traffic,time:450,clock:new WatchClock(0),
    globe:{select(){},reset(){},setOverview(region,ports){views.push([region,ports.map(p=>p.lon)]);}},
    ...bare()});
  watch.clock.move(450,0,0);
  watch.showRegion('ulsan');
  assert.equal(watch.area.ports.A,undefined);
  assert.deepEqual(watch.area.flights.map(f=>f.id),['USN-F1']);
  assert.equal(watch.area.airborne[0],1);
  assert.equal(watch.weatherCity,'ulsan');
  assert.equal(aircraftState(combined,traffic[1]).asset_id,'amvlab_evtol');
  assert.equal(watch.aircraft('scenario:UAM11').flight_id,'F1');
  assert.equal(watch.schedule('C').movements.length,1);
  assert.equal(watch.schedule('A').movements.length,1);
  assert.equal(totalsAt(watch.area,510).arrivals,1);
  watch.showRegion('seoul');
  assert.equal(watch.weatherCity,'seoul');
  watch.showRegion('all');
  assert.equal(watch.area,combined);
  assert.equal(watch.clock.seconds(9999),450);
  assert.equal(watch.traffic.length,2);
  assert.equal(totalsAt(watch.area,510).arrivals,2);
  assert.deepEqual(views,[['ulsan',[129.1,129.4]],['seoul',[127,127.1]],['all',[127,127.1,129.1,129.4]]],'the map goes where the charts go');
  assert.equal(regionalDay(day,'ulsan'),day);
});
test('vertiport schedule uses the watch cursor, separating gate and pad events without leaking future times',()=>{
  const [arrival]=watchSchedule(day,'B',510).movements;
  assert.equal(watchSchedule(day,'B',510).vertiport_id,'B');
  assert.equal(arrival.direction,'arrival');
  assert.equal(arrival.actual_touchdown_s,505);
  assert.equal(arrival.ata_s,null);
  assert.equal(watchSchedule(day,'B',517).movements[0].ata_s,516);
  const [departure]=watchSchedule(day,'A',410).movements;
  assert.equal(departure.atd_s,403);
  assert.equal(departure.actual_takeoff_s,null);
  assert.equal(departure.counterpart,'B');
  assert.equal(watchSchedule(day,'B',410).movements[0].gate,null);
});

test('the board of a vertiport shows what is still to come, then the first flights of the next day',()=>{
  const first={...flight,id:'F1',scheduled:400,planned_landing:500,departure:403,takeoff:420,arrival:505,in_block:516};
  const second={...first,id:'F2',scheduled:900,planned_landing:1000,departure:960,takeoff:980,arrival:1070,in_block:1090};
  const daily={flights:[second,first]},ids=(id,time,side)=>portBoard(daily,id,time)[side].rows.map(f=>f.id);
  assert.deepEqual(ids('B',100,'arrivals'),['F1','F2']);
  assert.deepEqual(ids('B',510,'arrivals'),['F1','F2'],'landed, still taxiing in');
  assert.deepEqual(ids('B',516,'arrivals'),['F2']);
  assert.deepEqual(ids('A',970,'departures'),['F2'],'left its stand, not yet in the air');
  assert.deepEqual(portBoard(daily,'A',980).departures,{nextDay:true,rows:[first,second]});
  assert.deepEqual(portBoard(daily,'A',980).arrivals,{nextDay:true,rows:[]});
  assert.equal(portBoard({flights:Array(20).fill(first)},'B',0,{limit:8}).arrivals.rows.length,8);
  assert.equal(minutesLeft(first,100),7);assert.equal(minutesLeft({planned_landing:200},199),1,'never nought minutes while it flies');
});
test('the busiest hour of the day is found on its curve',()=>{
  const curve=softCurve(Array.from({length:1440},(_,i)=>i>=300&&i<900?(i>=600&&i<660?30:10):0));
  const from=busiestHour(curve);
  assert.ok(from>=585&&from<=615,String(from));
  assert.equal(busiestHour(curve),from);
});

test('ground monitor distinguishes an aircraft taxiing in from an occupied or cleared stand',()=>{
  const next={...flight,origin:'B',destination:'C',departure:600,stand_cleared:610,in_block:704};
  const daily={...day,flights:[flight,next]};
  const taxi=watchDeck(daily,'B',510,[{flight,phase:'gate_in',ground:true}]);
  assert.equal(taxi.standing.length,0);
  assert.equal(taxi.movements[0].to,'G4');
  assert.equal(watchDeck(daily,'B',520,[]).standing[0].aircraft_id,'UAM11');
  assert.equal(watchDeck(daily,'B',611,[]).standing.length,0);
});

test('watch projects the whole fleet with shared scratch space and independent snapshot values',()=>{
  let conversions=0;
  class Cartesian3{
    static fromDegrees(x,y,z,ellipsoid,result=new Cartesian3()){return Object.assign(result,{x,y,z});}
  }
  const C={Cartesian3,Math:{toRadians:d=>d*Math.PI/180},
    Transforms:{eastNorthUpToFixedFrame(p,e,result){
      if(!result)conversions++;
      return Object.assign(result??{},{x:p.x});
    }},
    Matrix4:{multiplyByPointAsVector:(frame,v,out)=>Object.assign(out,{x:frame.x+v.x,y:v.y,z:v.z})}};
  const rows=[0,1,2].map(k=>Object.freeze({lat:37,lon:127+k,alt:140+k,phase:'cruise',ground:false,
    pose:Object.freeze({velocity_ned_mps:[k,5,-2]}),flight:{...flight,aircraft:'UAM'+k}}));
  const first=watchSnapshot(C,day,rows,441,1,1,1).entities;
  assert.equal(conversions,1);
  watchSnapshot(C,day,[...rows].reverse(),442,1,1,2);
  assert.equal(conversions,2);
  for(const [k,state] of first.entries()){
    assert.equal(state.entity_id,'scenario:UAM'+k);
    assert.deepEqual(state.position_ecef_m,[127+k,37,140+k]);
    assert.deepEqual(state.velocity_ecef_mps,[132+k,k,2]);
    assert.equal(state.state_time,441);
  }
  assert.deepEqual(watchSnapshot({},day,[],0,1,1,0).entities,[]);
});

test('watch uses shared scenario identifiers and the simulator flight track format',()=>{
  class Cartesian3 {
    constructor(x,y,z){Object.assign(this,{x,y,z});}
    static fromDegrees(x,y,z){return new Cartesian3(x,y,z);}
  }
  const C={Cartesian3,Math:{toRadians:d=>d*Math.PI/180},Transforms:{eastNorthUpToFixedFrame:p=>p},
    Matrix4:{multiplyByPointAsVector:(_,v)=>v}};
  const points=[[4400,1270000000,375000000,1000,3590,20,982,2],[4410,1270010000,375000000,1100,10,30,980,3]];
  const row={...projectTrack(points,441),flight,phase:'climb',ground:false};
  const snapshot=watchSnapshot(C,day,[row],441,15,-1,1);
  assert.equal(snapshot.clock_rate,15);
  assert.equal(snapshot.entities[0].entity_id,'scenario:UAM11');
  assert.equal(snapshot.entities[0].visual_asset_id,'kp2a');
  assert.equal(snapshot.entities[0].source,'scenario');
  assert.equal(snapshot.entities[0].variant_id,'scenario:UAM11');
  const [ulsan]=watchSnapshot(C,day,[{...row,flight:{...flight,region:'ulsan',aircraft:'USN-UAM11'}}],441,15,-1,1).entities;
  assert.deepEqual([ulsan.entity_id,ulsan.variant_id],['scenario:USN-UAM11','scenario:UAM11']);
  const project=(r,time)=>watchSnapshot(C,day,[r],time,1,-1,1).entities[0];
  const raw=project({...row,pose:{rotor_radps:0,tilt_deg:28,pitch_deg:1,roll_deg:2}},441);
  assert.equal(raw.orientation_source,'attitude');assert.equal(raw.tilt_deg,28);
  assert.equal(raw.rotor_radps,0);assert.equal(raw.motion_estimated,false);
  const p=(t,phase,spd=10)=>[t*10,1270000000,375000000,1000,0,spd,950,phase];
  const sample={...day,phases:['gate_out','takeoff','climb','cruise'],flights:[{...flight,departure:438}]};
  const slice={0:[p(438,0),p(439,1),p(440,2),p(441,2)]};
  const following={0:[p(441,2),p(442,2),p(443,2),p(444,3)]};
  const at=t=>project(trafficAt(sample,slice,t,following)[0],t);
  assert.equal(at(441).tilt_visual_deg,22.5);
  assert.equal(at(441).rotor_radps,undefined);assert.equal(at(441).tilt_deg,undefined);
  assert.equal(at(438).carrier_visual.phase,'loaded');
  assert.equal(at(439).carrier_visual,undefined);
  assert.equal(project({...row,phase:'cruise'},441).tilt_visual_deg,90);
  const monitor=new OperationsWatch({day,time:441,traffic:[row]});
  assert.deepEqual(monitor.track('scenario:UAM11').points,[[127,37.5,100,440],[127.001,37.5,110,441]]);
  assert.equal(monitor.track('scenario:OTHER'),null);
});

test('current Seoul conditions drive existing sky controls, leaving simulator preferences intact',()=>{
  const look={time:'noon',weather:'fair',station:{temperature_c:11}};
  const presets={rain:{station:{rain_mm_h:7}}};
  const result=watchSky(look,{wind_direction_deg:90,wind_speed_ms:3,temperature_c:2,pressure_hpa:1000},'rain',90000,presets);
  assert.equal(result.station.rain_mm_h,7);
  assert.equal(result.time,'night');
  assert.equal(result.weather,'rain');
  assert.equal(result.station.wind_east_mps,-3);
  assert.equal(look.station.temperature_c,11);
  assert.equal(watchSky(look,null,'unknown',12*3600).station,undefined);
});

test('an observation is drawn with its own cloud and its own amount, never with one that was chosen here',()=>{
  const point=code=>({wind_direction_deg:90,wind_speed_ms:3,temperature_c:2,pressure_hpa:1000,weather_code:code});
  const sky=(kind,code,look={weather:'rain',amount:80,ceiling:300})=>watchSky(look,point(code),kind,43200,SCENE_WEATHER);
  assert.equal(sky('broken',2).weather,'broken');
  const manual={weather:'fair',coverage:17};
  const seen=watchSky(manual,{...point(2),cloud_cover_percent:72},'broken',43200,SCENE_WEATHER);
  assert.equal(lookParameters(seen).cloud.coverage,.72);
  assert.equal(sky('sun',0,manual).coverage,undefined);
  for(const kind of ['sun','broken','rain'])assert.deepEqual([sky(kind).amount,sky(kind).ceiling],[undefined,undefined],kind);
  // Drizzle, steady rain, a downpour: the words of the observation, as steps of the weather's own slider.
  const rain=[51,61,63,65,82].map(code=>sky('rain',code)),snow=[71,73,75].map(code=>sky('snow',code));
  assert.deepEqual(rain.map(look=>look.amount),[.5,2,6,20,40]);
  assert.deepEqual(snow.map(look=>look.amount),[.5,1.8,5]);
  for(const look of rain){assert.equal(look.station.rain_mm_h,look.amount);assert.ok(SCENE_WEATHER.rain.falls.steps.includes(look.amount));}
  for(const look of snow){assert.equal(look.station.snow_water_mm_h,look.amount);assert.ok(SCENE_WEATHER.snow.falls.steps.includes(look.amount));}
  const drawn=rain.map(look=>lookParameters(look).precipitation.rain);
  assert.deepEqual(drawn,[...drawn].sort((a,b)=>a-b));
  assert.equal(sky('rain').station.rain_mm_h,SCENE_WEATHER.rain.station.rain_mm_h,'a report without a code keeps the usual rain');
});

test('the actual service day rolls at 06:30 KST even across sleep, independent of a private cursor',()=>{
  const before=Date.parse('2026-12-17T06:29:59+09:00'),start=23400;
  const clock=new WatchClock(start);
  clock.calibrate(before,before+4500,before+5500);
  const client=before+5000;
  const cleared=[];
  const watch=new OperationsWatch({clock,override:true,epoch:10,traffic:[1],nextWeather:Infinity,...bare(),
    globe:{flightTrack:{clear:()=>cleared.push('track')},trajectory:{clear:()=>cleared.push('path')}}});
  watch.checkDay(client);
  assert.equal(watch.override,true);
  assert.equal(watch.checkDay(client+1000),true);watch.checkDay(client+2000);
  assert.deepEqual(cleared,['track','path']);
  assert.equal(watch.nextWeather,0);assert.equal(watch.override,false);
  clock.move(45000,0,client+3000);
  watch.override=true;
  watch.checkDay(client+3000);
  assert.equal(watch.override,true);
  watch.checkDay(client+2*86400000);
  assert.equal(clock.seconds(client+2*86400000),45000);
  assert.equal(watch.override,false);
  assert.equal(cleared.length,2);
});

test('a thunder report lights the storm irrespective of rain rate, and the next report clears it',()=>{
  const sky=(before,kind,weather_code,wind_speed_ms=3)=>watchSky(before,
    {wind_direction_deg:90,wind_speed_ms,temperature_c:12,pressure_hpa:1000,weather_code},kind,43200,SCENE_WEATHER);
  const before={weather:'rain',thunder:true,mist:'fog',amount:15,season:'winter'};
  const shower=sky(before,'rain',82);
  assert.equal(shower.amount,40);
  assert.ok(!('thunder' in shower)&&!('mist' in shower));
  for(const code of [95,96,99]){
    const storm=sky(shower,'storm',code);
    assert.equal(storm.weather,'rain');
    assert.equal(storm.thunder,true);
    assert.ok(lookParameters(storm).precipitation.thunder>0);
    assert.equal(storm.station.rain_mm_h,storm.amount);
    assert.equal(storm.mist,undefined);
    assert.equal(sky(storm,'rain',82).thunder,undefined);
  }
  assert.equal(sky(shower,'storm',95,19).thunder,true,'the wind can exceed the saved station limit');
  for(const kind of ['haze','fog']){
    const report=sky(before,kind,45);
    assert.equal(report.weather,kind);
    assert.equal(report.mist,undefined,'an observation uses its own preset');
    assert.equal(report.thunder,undefined);
  }
  const unknown=watchSky(before,null,'unknown',43200,SCENE_WEATHER);
  assert.ok(!('thunder' in unknown)&&!('mist' in unknown));
  assert.equal(before.mist,'fog');
  assert.equal(before.thunder,true);
});

test('the monitoring does not begin with the weather chosen on the map, only with how the map is drawn',()=>{
  const chosen=sceneLook({time:'sunset',weather:'rain',amount:30,ceiling:600,thunder:true,mist:'fog',season:'winter',quality:'high',softEdges:false});
  const begun=sceneLook(watchStart(chosen)),usual=sceneLook({});
  for(const key of WATCH_WEATHER_KEYS)assert.equal(begun[key],usual[key],key);
  assert.ok(!('thunder' in begun)&&!('mist' in begun));
  for(const key of ['style','season','quality','softEdges'])assert.equal(begun[key],chosen[key],key);
});

test('weather choices stay local to the monitor across shared graphics changes and the return to live',()=>{
  const view=new ViewSettings();
  view.set({look:{weather:'rain',thunder:true,mist:'fog',quality:'high'}});
  const local=view.own(WATCH_WEATHER_KEYS);
  assert.deepEqual(local.value.look,{quality:'high'});
  const document=fakeDocument,watch=new OperationsWatch({look:sceneLook(local.value.look),applySceneLook(){},paintCard(){},normalize:sceneLook});
  const control=watch.sceneControl=sceneLookSetting({document,settings:local,
    choices:{weather:SCENE_WEATHER,time:SCENE_TIMES,season:SCENE_SEASONS,style:SCENE_STYLES},
    defaults:watch.look,normalize:input=>watch.normalizeSky(input),
    extension:observedWeather({document,live:()=>!watch.override,conditions:skyConditions}),
    apply:value=>watch.applyWeatherChoice(value)});
  const point={weather_code:65,cloud_cover_percent:55,wind_direction_deg:90,wind_speed_ms:3,temperature_c:12,pressure_hpa:1000};
  const seen=watch.look=watchSky(control.value,point,'rain',43200,SCENE_WEATHER);
  control.reflect(seen);
  view.set({look:{quality:'low',mist:'haze'}});
  assert.ok(!watch.override);
  assert.equal(watch.look.station,seen.station);
  assert.equal(control.value.coverage,55);
  assert.equal(watch.look.mist,undefined);
  for(const [key,value] of [['mist','fog'],['mist','haze'],['thunder',true],['time','dawn']]){
    assert.ok(control.set(key,value));
    assert.equal(watch.override,true);
    assert.equal(watch.look.station,undefined);
    assert.deepEqual(watch.look.observedWind,seen.observedWind);
    assert.equal(watch.look[key],value);
    watch.observe();
    assert.deepEqual(watch.look,{...seen,quality:'low'});
  }
  assert.deepEqual(view.value.look,{weather:'rain',thunder:true,mist:'haze',quality:'low'});
  watch.look=watchSky(control.value,{...point,weather_code:95},'storm',43200,SCENE_WEATHER);
  control.reflect(watch.look);
  view.set({look:{quality:'high'}});
  assert.ok(!watch.override);
  assert.equal(control.value.coverage,55,'graphics changes preserve observed cover below the manual storm minimum');
  assert.ok(control.set('thunder',false));
  assert.equal(watch.override,true);
  assert.equal(watch.look.thunder,undefined);
  watch.observe();
  assert.equal(watch.look.thunder,true,'the original thunderstorm comes back');
  assert.equal(local.value.look.thunder,true);
  control.release();
});

test('the manual weather card names both thunder and mist in the current language',()=>{
  let title;
  const watch=new OperationsWatch({look:sceneLook({weather:'rain',mist:'fog',thunder:true,amount:2}),override:true,
    choices:{weather:SCENE_WEATHER},card:{button:{toggleAttribute(){}},update(_,sky){title=sky.name;}},t:ko=>ko});
  watch.paintCard();
  assert.equal(title,'뇌우, 저시정');
  watch.english=true;watch.paintCard();
  assert.equal(title,'Storm, Low visibility');
  watch.look=sceneLook({weather:'clear',mist:'haze'});
  watch.paintCard();
  assert.equal(title,'Haze');
  watch.look=sceneLook({weather:'rain',amount:40});
  watch.paintCard();
  assert.equal(title,'Rain');
});

test('the map is made ready in the light of the hour in Seoul, before the day is there',()=>{
  const chosen=sceneLook({time:'sunset',weather:'rain',amount:30,season:'winter',quality:'high'});
  // A winter morning is dark until half past seven, a summer evening light until eight.
  for(const [clock,time] of [['12-30T03:10','night'],['12-30T07:10','night'],['12-30T08:00','morning'],['12-30T12:30','noon'],['12-30T15:00','afternoon'],
    ['12-30T17:10','sunset'],['12-30T18:20','night'],['12-30T23:59','night'],['06-21T04:30','night'],['06-21T05:30','morning'],['06-21T18:20','afternoon'],
    ['06-21T19:40','sunset'],['06-21T20:40','night'],['03-21T06:40','morning'],['03-21T18:20','sunset'],['03-21T19:30','night']]){
    const look=sceneLook(hourLook(chosen,Date.parse(`2026-${clock}:00+09:00`)));
    assert.equal(look.time,time,clock);assert.equal(look.weather,sceneLook({}).weather);assert.equal(look.season,'winter');
  }
});

test('the way back to the observed weather puts back what stood before the choice, with or without a report',()=>{
  const drawn=[],seen={time:'noon',weather:'fair',coverage:37,style:'realistic',station:{version:1},observedWind:[3,1],season:'auto'};
  let shown={...seen};
  const watch=new OperationsWatch({look:seen,applySceneLook:look=>drawn.push(look),
    sceneControl:{get value(){return shown;},reflect(look){shown=look;}}});
  watch.chooseSky();watch.look=shown={...seen,weather:'snow',amount:.3,coverage:93,ceiling:600,station:undefined,season:'winter'};
  watch.chooseSky();                                   // a second choice does not become the observed weather
  assert.equal(watch.override,true);
  watch.observe();
  assert.equal(watch.override,false);assert.equal(watch.skyKey,'','the next tick reads the newest report');
  assert.equal(shown.coverage,37);
  assert.equal(shown.weather,'fair');assert.equal(shown.amount,undefined);assert.equal(shown.ceiling,undefined);
  assert.deepEqual(shown.station,{version:1});assert.deepEqual(shown.observedWind,[3,1]);
  assert.equal(shown.season,'winter','the season and the graphics are no part of the observation');
  assert.equal(drawn.length,1);
  watch.observe();assert.equal(drawn.length,1,'nothing to go back from');
});

test('weather follows both cities and a late or failed response cannot replace the other city',async t=>{
  const pending={},cards=[];
  t.mock.method(globalThis,'fetch',async url=>new Promise(resolve=>{
    pending[url.split('=')[1]]=point=>resolve({ok:!!point,json:async()=>({
      points:[{temperature_c:12,pressure_hpa:1010,observed_time:new Date().toISOString(),...point}],
      received_time:Date.now()/1000})});
  }));
  const watch=new OperationsWatch({day:{regions:{seoul:{},ulsan:{}}},clock:new WatchClock(23400),weatherCity:'seoul',
    ...bare((city,text)=>cards.push([city,text]))});
  const seoul={latitude:37.55,longitude:127,weather_code:61,wind_direction_deg:90,wind_speed_ms:4};
  const ulsan={latitude:35.54,longitude:129.3,weather_code:71,wind_direction_deg:180,wind_speed_ms:6};
  const first=watch.refreshWeather();
  assert.deepEqual(Object.keys(pending),['seoul','ulsan']);
  watch.weatherCity='ulsan';
  pending.ulsan(ulsan);pending.seoul(seoul);await first;
  assert.match(cards.find(([city])=>city==='seoul')[1],/12/);
  assert.equal(watch.kind,'snow');assert.equal(watch.point.wind_speed_ms,6);
  const next=watch.refreshWeather();
  pending.ulsan(null);pending.seoul(seoul);await next;
  assert.equal(cards.filter(([city])=>city==='ulsan').at(-1)[1],'','an old report is not said');
  assert.equal(watch.point,null);
  watch.showWeather('seoul');
  assert.equal(cards.at(-1)[0],'seoul');assert.match(cards.at(-1)[1],/12/);
  assert.ok(watch.nextWeather<=Date.now()+60000);
});

test('strong display winds retain their speed and bearing without a departure sample, calm needs no bearing',()=>{
  const point={temperature_c:4,pressure_hpa:1005,wind_speed_ms:18,wind_direction_deg:270};
  const look=watchSky({},point,'sun',30000);
  assert.equal(look.station,undefined);assert.equal(lookParameters(look).precipitation.wind[0],18);
  assert.equal(lookParameters(look).look.observedWind,undefined);
  const partial=watchSky({},{...point,pressure_hpa:null,wind_speed_ms:7},'rain',30000);
  assert.equal(lookParameters(partial).precipitation.wind[0],7);
  const calm=watchSky({},{...point,wind_speed_ms:0,wind_direction_deg:null},'sun',30000);
  assert.equal(Math.hypot(calm.station.wind_north_mps,calm.station.wind_east_mps),0);
});

test('a planned flight is shown by the aircraft that stands ready for it, and by no other',()=>{
  const flight=(id,aircraft,scheduled)=>({id,aircraft,scheduled}),first=flight('F1','A',100),second=flight('F2','A',900),other=flight('F3','B',300);
  const watch=Object.assign(Object.create(OperationsWatch.prototype),{day:{flights:[second,other,first]},time:500,
    traffic:[{flight:other}],parked:[{flight:first}]});
  assert.equal(watch.nextFlight('A'),second);
  assert.equal(watch.nextFlight('B'),null);
  assert.equal(watch.shownBy(second),'A');
  assert.equal(watch.shownBy(other),'B','the one that flies it');
  assert.equal(watch.shownBy(flight('F9','A',2000)),null,'its flight after the next');
});
test('minutes late count from five, and a replay knows where the present is',async()=>{
  const {lateMinutes}=await import('../../../solutions/aam/integrated_operations/ui/integrated_operations/watch_delay.js');
  const flight=late=>({planned_landing:1000,landing:1000+late,arrival:1000+late,landed:1000+late});
  assert.equal(lateMinutes(flight(120)),0);assert.equal(lateMinutes(flight(420)),7);
  const clock=new WatchClock(0),now=Date.UTC(2026,0,1,3);
  assert.equal(clock.present(now),clock.seconds(now));
  clock.move(clock.present(now)-600,10,now);
  assert.equal(Math.round(clock.present(now)-clock.seconds(now)),600);
  assert.ok(clock.present(now+70000)-clock.seconds(now+70000)<0);
});

test('a late flight says what was planned and why it is late, the flight before it included', () => {
  const before = {id: 'A', aircraft: 'U1', scheduled: 1800, planned_landing: 3000, arrival: 4200}, late = {id: 'B', aircraft: 'U1', scheduled: 3600, departure: 4800, planned_landing: 7200, arrival: 8400};
  const watch = Object.assign(Object.create(OperationsWatch.prototype), {t: ko => ko, time: 5000, day: {flights: [before, late]}, slices: {}});
  assert.deepEqual(watch.lateBy(late), {by: '20분 지연', plan: '계획 02:00 도착', why: '출발\u00a020분\u00a0늦음\u00a0(앞\u00a0편\u00a0지연)'});
  assert.equal(watch.lateBy({...late, arrival: 7300}), null);
});

test('an aircraft that holds says whom it waits for: on its pad, before it there, or still on its stand', () => {
  const held = {id: 'A', aircraft: 'U1', origin: 'P1', destination: 'P2', arrival_fato: 'F2', stand: 'G3', arrival: 500};
  const why = (others, traffic = []) => OperationsWatch.prototype.waitsFor.call({t: ko => ko, time: 100, traffic, day: {flights: [held, ...others]}}, {phase: 'hold', flight: held});
  const lands = {id: 'B', aircraft: 'U2', origin: 'P3', destination: 'P2', arrival_fato: 'F2', arrival: 300}, lifts = {id: 'C', aircraft: 'U3', origin: 'P2', departure_fato: 'F2', takeoff: 200};
  assert.deepEqual(why([], [{flight: lands, phase: 'landing'}]), {text: 'FATO 2 사용 중', label: 'B', id: 'U2'});
  assert.equal(why([lands]).text, 'FATO 2 앞 순서'); assert.equal(why([lands, lifts]).text, 'FATO 2 이륙 먼저');
  assert.deepEqual(why([{id: 'D', aircraft: 'U4', origin: 'P2', departure_fato: 'F1', departure_stand: 'G3', stand_cleared: 550}]), {text: '주기장 3 사용 중', label: 'D', id: 'U4'});
  assert.equal(why([]), null, 'nothing is said that the day does not tell');
});
