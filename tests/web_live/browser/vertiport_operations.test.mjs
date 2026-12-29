import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {VertiportPanel} from '../../../solutions/aam/integrated_operations/ui/operations/vertiport_panel.js';
import {StakeholderPanel} from '../../../solutions/aam/integrated_operations/ui/operations/stakeholder_panel.js';
import {LiveGlobe} from '../../../visualization/web/globe.js';
import {uprightLayout,chargerLabels} from '../../../platform/web/vertiport_layout_view.js';
import {MINUTE,resourcesOf,resourceState,nearestWeather,weatherSymbol} from '../../../platform/web/vertiport_operations.js';
import {scheduleDay,scheduleClock} from '../../../solutions/aam/integrated_operations/ui/operations/vertiport_schedule.js';
const now=Date.parse('2026-09-10T08:30:00Z');
const record={id:'VP1',name:'여의도',layout:{frame:{latitude:37.5,longitude:127},bounds_m:{min:[-30,-30],max:[30,30]},platform:{corners_m:[[-30,-30],[30,-30],[30,30],[-30,30]]},
  fatos:[{id:'F1',role:'both',center_m:[0,20],radius_m:9}],gates:[{id:'G1',center_m:[0,-10],radius_m:5}],chargers:[{id:'C1',gate:'G1',center_m:[10,-10],radius_m:2}],
  edges:[{id:'E1',from:'F1',to:'G1',points_m:[[0,20],[0,-10]],width_m:3}]}};
test('panel unrotates the design at any heading without moving saved geometry',()=>{
  const expected=uprightLayout(record.layout,resourcesOf(record));
  for(const heading of [35,90,180,275]){
    const copy=structuredClone(record),angle=heading*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
    const rotate=([x,y])=>[x*c+y*s,-x*s+y*c];copy.layout.frame.heading_deg=heading;
    copy.layout.platform.corners_m=copy.layout.platform.corners_m.map(rotate);
    for(const key of ['gates','fatos','chargers'])copy.layout[key].forEach(r=>r.center_m=rotate(r.center_m));
    copy.layout.edges.forEach(r=>r.points_m=r.points_m.map(rotate));const before=structuredClone(copy);
    const actual=uprightLayout(copy.layout,resourcesOf(copy));assert.deepEqual(copy,before);
    actual.corners.flat().forEach((v,i)=>assert.ok(Math.abs(v-expected.corners.flat()[i])<1e-9));
    actual.resources.forEach((r,i)=>{if(r.center_m)r.center_m.forEach((v,j)=>assert.ok(Math.abs(v-expected.resources[i].center_m[j])<1e-9));});
  }
});
test('charger badges are outside the gate footprint and separated even in a crowded row',()=>{
  const chargers=Array.from({length:12},(_,i)=>({kind:'charger',key:`charger:C${i}`,id:`C${i}`,center_m:[i<6?-10:10,0]}));
  const labels=[...chargerLabels(chargers,[-30,-30],[30,30],5).values()];
  for(const b of labels)assert.ok(b.x+b.width/2 < -30 || b.x-b.width/2 > 30);
  for(let i=0;i<labels.length;i++)for(let j=i+1;j<labels.length;j++)if(labels[i].x===labels[j].x)
    assert.ok(Math.abs(labels[i].y-labels[j].y)>(labels[i].height+labels[j].height)/2);
  const perturbed=chargers.map((r,i)=>({...r,center_m:[r.center_m[0],(i%3)*1e-12]}));
  assert.deepEqual([...chargerLabels(perturbed,[-30,-30],[30,30],5).keys()],chargers.map(r=>r.key),'inverse-rotation roundoff must not shuffle labels');
});
test('the full day follows the operating clock, spans midnight and keeps both directions in order',()=>{
  const movements=[3600,1800,0,-1,3599].map((offset,i)=>({time_s:86300+offset,flight_id:'F'+i,
    direction:i%2?'arrival':'departure'}));
  const data={time_s:100,movements},live={clock:'23:58:20'};
  const day=scheduleDay(data,live);
  assert.equal(scheduleClock(day.rows.at(-1).time_s),'24:58:20');
  assert.deepEqual(day.rows.map(row=>row.flight_id),['F3','F2','F1','F4','F0']);
  assert.equal(day.next,1);
  assert.equal(scheduleDay(data,{time_s:88100}).next,2);
  assert.equal(scheduleDay(data,{time_s:95000}).next,5);
  assert.equal(movements[0].flight_id,'F0');
  assert.equal(scheduleDay({movements},null).now,null);
});
test('unknown is not free, closures preserve occupancy and show conflicts',()=>{
  const resource=resourcesOf(record)[0],flights=[{callsign:'TEST',bookings:[{key:resource.key,start:now-MINUTE,end:now+MINUTE}]}];
  assert.equal(resourceState(resource,[],{},now,false).state,'unknown');
  assert.equal(resourceState(resource,flights,{},now).state,'occupied');
  const closed={[resource.key]:{reason:'시설 점검'}};
  assert.deepEqual(resourceState(resource,flights,closed,now),{state:'conflict',occupants:['TEST'],reason:'시설 점검'});
  assert.equal(resourceState(resource,flights,{},now+MINUTE).state,'free','end boundary is not occupied');
});
test('nearest weather reports distance, unknown/stale data and UTC observation correctly',()=>{
  const payload={received_time:now/1000,points:[{latitude:35,longitude:128,observed_time:'2026-09-10T08:30'},{latitude:37.5,longitude:127,observed_time:'2026-09-10T08:30',weather_code:61}]};
  const weather=nearestWeather(record,payload,now);assert.equal(weather.distance_km,0);assert.equal(weather.stale,false);assert.equal(weather.observed_ms,now);
  assert.equal(nearestWeather(record,payload,now+61*MINUTE).stale,true);assert.equal(nearestWeather(record,{},now),null);
  for(const [code,symbol] of [[0,'sun'],[1,'partly'],[2,'broken'],[3,'cloud'],[45,'fog'],[61,'rain'],[71,'snow'],[95,'storm']])assert.equal(weatherSymbol({weather_code:code})[0],symbol);
  assert.equal(weatherSymbol(null)[0],'unknown');assert.match(weatherSymbol({cloud_cover_percent:50})[1],/추정/);
  // Without a code, by the cover: the bounds of the weathers a scene can be drawn with.
  for(const [cover,symbol] of [[0,'sun'],[14,'sun'],[15,'partly'],[54,'partly'],[55,'broken'],[87,'broken'],[88,'cloud'],[100,'cloud']])
    assert.equal(weatherSymbol({cloud_cover_percent:cover})[0],symbol,cover+'%');
});
async function harness(api={}){
  const document={...fakeDocument,body:new FakeElement('body')};
  const panel=new VertiportPanel({document,now:()=>now,api:{list:async()=>({vertiports:[record,{...record,id:'VP2',name:'잠실'}]}),weather:async()=>({points:[]}),...api}});
  const body=new FakeElement('div');panel.render(body);await panel.ready;return {panel,body,document};
}
test('the monitor is read only, clears selection on a deck change and still collapses',async()=>{
  const {panel,body,document}=await harness();
  assert.equal(body.querySelector('#vp-select').children.length,2);assert.equal(panel.record.id,'VP1');
  panel.open();assert.ok(panel.console.querySelector('.vp-layout'));
  assert.doesNotMatch(panel.console.textContent,/예시|연습|보고 초안|협조 요청|시험/);
  assert.equal(panel.console.querySelector('.vp-report-form'),null);
  panel.selectedResource='gate:G1';await panel.choose('VP2');
  assert.equal(panel.selectedResource,null);assert.equal(panel.record.id,'VP2');
  panel.fold();assert.equal(panel.consoleBody.inert,true);panel.fold();assert.equal(panel.consoleBody.inert,false);
  panel.close();assert.equal(document.body.getAttribute('data-vp-console'),null);panel.destroy();assert.equal(panel.liveTimer,null);
});
test('no in-view facility retains selection and explains rather than choosing off screen',async()=>{
  const {panel}=await harness();panel.chooseView();assert.equal(panel.selectedId,'VP1');assert.match(panel.notice,/시야 안/);panel.destroy();
});
test('the continuous board keeps recorded times, future rows and a user scroll across refreshes',async()=>{
  const movements=[-14,-4,1,29,32,665].map((m,i)=>({flight_id:'FPL0'+i,aircraft_id:'UAM'+i,time_s:900+m*60,
    direction:i%2?'departure':'arrival',counterpart:'VP2',gate:'G1',fato:'F1',status_text:'예정',
    atd_s:i===1?707:null,ata_s:i===0?62:null}));
  const {panel}=await harness({scenarioVertiport:async id=>({vertiport_id:id,time_s:900,clock:'00:15:00'}),
    vertiportSchedule:async id=>({vertiport_id:id,time_s:900,movements})});
  await panel.showInfo('VP1');
  const board=panel.monitor.schedule;
  assert.equal(board.items.length,6);
  assert.equal(board.next,2);
  assert.match(panel.info.textContent,/잠실/);
  assert.match(panel.info.textContent,/ATA 00:01:02/);assert.match(panel.info.textContent,/ATD 00:11:47/);
  assert.match(panel.info.textContent,/ATD —/);
  assert.doesNotMatch(panel.info.textContent,/30분|1시간/);
  board.marker.offsetTop=246;board.head.offsetHeight=26;board.align();
  assert.equal(board.scroll.scrollTop,220);
  board.scroll.onscroll();assert.ok(board.follow);
  board.scroll.scrollTop=31;board.scroll.onscroll();assert.equal(board.follow,false);
  panel.live.time_s=1700;panel.updateLive();
  assert.equal(board.scroll.scrollTop,31);assert.equal(board.next,3);
  assert.equal(board.jump.textContent,'실시간 보기');
  board.marker.offsetTop=300;board.jump.click();assert.equal(board.scroll.scrollTop,274);
  assert.equal(board.follow,true);
  await panel.showInfo('VP1');assert.ok(panel.monitor.schedule.follow);panel.destroy();
});
test('picking a port puts the board before ground status and filters both sides of now',async()=>{
  const movements=[20,30,60,90].map((time_s,i)=>({flight_id:'F'+i,time_s,aircraft_id:'A'+i,
    direction:i%2?'arrival':'departure',counterpart:'VP2'}));
  const {panel}=await harness({vertiportSchedule:async id=>({vertiport_id:id,time_s:45,movements})});
  await panel.showInfo('VP1');
  const {schedule:s,root}=panel.monitor;
  assert.equal(root.children[1],s.node);
  assert.ok(root.querySelector('.vp-ground-column'));
  s.filters[1].click();
  assert.deepEqual(s.items.map(i=>i.node.getAttribute('data-direction')),['departure','departure']);
  assert.equal(s.next,1);
  s.filters[2].click();
  assert.equal(s.filters[2].getAttribute('aria-pressed'),'true');
  assert.equal(s.items.length,2);
  assert.equal(s.next,1);
  panel.schedule={...panel.schedule,movements:[movements[0]]};
  s.paint();assert.match(s.scroll.textContent,/해당 운항편 없음/);
  s.filters[0].click();assert.equal(s.items.length,1);assert.ok(s.follow);
  panel.destroy();
});

test('deleted facilities close the panel instead of acting on a stale selection',async()=>{
  const {panel}=await harness();panel.open();panel.api.list=async()=>({vertiports:[]});await panel.refresh();
  assert.equal(panel.record,undefined);assert.equal(panel.console,null);panel.destroy();
});
test('destroy ignores late list and weather responses',async()=>{
  let resolve;const document={...fakeDocument,body:new FakeElement('body')};
  const panel=new VertiportPanel({document,api:{list:()=>new Promise(r=>resolve=r)}});panel.render(new FakeElement('div'));
  panel.destroy();resolve({vertiports:[record]});await panel.ready;assert.deepEqual(panel.records,[]);assert.equal(panel.console,null);
});
test('stakeholder vertiport role mounts the implemented view, other roles remain separate',()=>{
  let calls=0;const panel=new StakeholderPanel({document:fakeDocument,vertiportPanel:{render:()=>calls++,deactivate:()=>{}}}),body=new FakeElement('div');
  panel.render(body);body.querySelector('#stakeholder-tab-vertiport').click();assert.equal(calls,1);assert.equal(body.querySelector('#stakeholder-state'),null);
  body.querySelector('#stakeholder-tab-psu').click();assert.match(body.querySelector('#stakeholder-state').textContent,/준비 중/);
});
test('in-view selection excludes occluded/off-screen facilities and chooses the nearest screen centre',()=>{
  const C={SceneMode:{SCENE3D:3},Ellipsoid:{WGS84:{}},EllipsoidalOccluder:class{isPointVisible(p){return p[0]!==9;}},Cartesian3:{fromDegrees:(...v)=>v},SceneTransforms:{worldToWindowCoordinates:(_s,p)=>({x:p[0],y:p[1]})}};
  const host={C,viewer:{canvas:{clientWidth:100,clientHeight:100},scene:{mode:3},camera:{positionWC:{}}}};
  const records=[[1,10,10],[2,48,48],[3,9,50],[4,200,40]].map(([id,longitude,latitude])=>({id,layout:{frame:{longitude,latitude}}}));
  assert.equal(LiveGlobe.prototype.vertiportInView.call(host,records),2);
  assert.equal(LiveGlobe.prototype.vertiportInView.call(host,[records[2],records[3]]),null);
  host.viewer.scene.mode=2;assert.equal(LiveGlobe.prototype.vertiportInView.call(host,[records[2]]),3);
});

test('vertiport ground card and flight board expose stop cause and actual gate reassignment',async()=>{
  const {panel}=await harness(),row={aircraft_id:'UAM0070',flight_id:'FPL70',phase:'gate_in',airborne:false,
    from:'F1',to:'G2',stand:'G2',ground_waiting:true,holding:false,on_ground:true,
    instruction:{action:'ground_wait',reason:'교차 유도로 통과 대기',blocked_by:['UAM0080'],wait_seconds:9},
    gate_assignment:{planned_stand:'G1',assigned_stand:'G2',revision:1,reason:'G1 실제 점유'}};
  panel.live={vertiport_id:'VP1',clock:'06:36:08',stands:{},stand_reservations:{G2:'FPL70'},
    standing:[],holding:[],outbound:[],inbound:[row],movements:[row],pads:{}};
  panel.open();panel.monitor.details.open=true;panel.updateLive();
  assert.match(panel.console.querySelector('.vp-ground').textContent,/지상 대기/);
  assert.match(panel.console.querySelector('.vp-ground').textContent,/교차 유도로 통과 대기/);
  assert.match(panel.console.querySelector('.vp-ground').textContent,/UAM0080/);
  const cells=panel.console.querySelector('.vp-board').querySelector('tbody').querySelector('tr').children;
  assert.match(cells[3].textContent,/G1.*G2/);assert.match(cells[3].getAttribute('title'),/계획 주기장.*배정 주기장/);
  assert.match(cells[4].getAttribute('title'),/교차 유도로 통과 대기/);
  panel.destroy();
});

test('map information uses the real deck and stops its polling when closed',async()=>{
 const panel=new VertiportPanel({document:fakeDocument,api:{list:async()=>({vertiports:[record]}),weather:async()=>({})},now:()=>now});
 await panel.showInfo('VP1');
 assert.equal(panel.selectedId,'VP1');
 assert.ok(panel.info.querySelector('.vp-layout'));assert.ok(panel.info.querySelector('.vp-schedule'));
 assert.doesNotMatch(panel.info.textContent,/버티포트 운영 열기|연습|예시|시설 보고/);
 assert.doesNotMatch(panel.info.textContent,/VERTIPORT|Control Panel/);
 assert.match(panel.info.textContent,/여의도/);
 panel.closeInfo();assert.equal(panel.info,null);assert.equal(panel.liveTimer,null);
 panel.destroy();
});

test('opening Control Panel replaces map info without losing deck selection or live polling',async()=>{
 const panel=new VertiportPanel({document:fakeDocument,api:{list:async()=>({vertiports:[record]}),weather:async()=>({})},now:()=>now});
 await panel.showInfo('VP1');panel.open();
 assert.equal(panel.info,null);assert.ok(panel.console);assert.equal(panel.selectedId,'VP1');assert.ok(panel.liveTimer);
 panel.destroy();
});

test('map info focuses the clicked deck once, not on live updates',async()=>{
 const focused=[];
 const panel=new VertiportPanel({document:fakeDocument,api:{list:async()=>({vertiports:[record]}),weather:async()=>({})},onFocus:r=>focused.push(r.id),now:()=>now});
 await panel.showInfo('VP1');assert.deepEqual(focused,['VP1']);
 panel.updateLive();assert.deepEqual(focused,['VP1']);panel.destroy();
});
test('closing map info before its data arrives does not move the camera',async()=>{
 let resolve;const focused=[];
 const panel=new VertiportPanel({document:fakeDocument,api:{list:()=>new Promise(r=>resolve=r),weather:async()=>({})},onFocus:r=>focused.push(r.id),now:()=>now});
 const pending=panel.showInfo('VP1');panel.closeInfo();resolve({vertiports:[record]});await pending;
 assert.deepEqual(focused,[]);panel.destroy();
});

test('a list that did not arrive is asked for again on its own, and the error clears when it does',async()=>{
  // A server on its way back up answers nothing for a few seconds; the panel
  // used to show the failure until the operator pressed the refresh button.
  let calls=0;const document={...fakeDocument,body:new FakeElement('body')};
  const panel=new VertiportPanel({document,listRetryMs:5,api:{list:async()=>{calls++;if(calls<3)throw new Error('offline');return {vertiports:[record]};},weather:async()=>({})}});
  panel.render(new FakeElement('div'));await panel.ready;
  assert.equal(calls,1);assert.equal(panel.error,'버티포트 목록 수신 실패, 재시도 중','one short line, not a sentence');
  await new Promise(r=>setTimeout(r,80));
  assert.equal(calls,3);assert.equal(panel.error,'');assert.equal(panel.records.length,1);
  panel.destroy();
});
test('a panel destroyed while a retry is pending does not ask again',async()=>{
  let calls=0;const document={...fakeDocument,body:new FakeElement('body')};
  const panel=new VertiportPanel({document,listRetryMs:5,api:{list:async()=>{calls++;throw new Error('offline');},weather:async()=>({})}});
  panel.render(new FakeElement('div'));await panel.ready;panel.destroy();
  await new Promise(r=>setTimeout(r,40));assert.equal(calls,1);
});
test('a stale deck response cannot overwrite the latest pick or its error',async()=>{
  let resolve;
  const {panel}=await harness({vertiportSchedule:id=>id==='VP1'?new Promise(done=>{resolve=done;}):Promise.reject(Error('offline'))});
  const pending=panel.showInfo('VP1');await new Promise(r=>setImmediate(r));
  await panel.showInfo('VP2');
  resolve({vertiport_id:'VP1',time_s:100,movements:[{flight_id:'OLD',time_s:103}]});
  await pending;
  assert.match(panel.info.textContent,/잠실/);assert.match(panel.info.textContent,/운항 일정 수신 실패/);
  assert.doesNotMatch(panel.info.textContent,/OLD|예시|연습/);panel.destroy();
});
test('a Physical deck without a plan reports missing coverage instead of local flights',async()=>{
  const {panel}=await harness({scenarioVertiport:async vertiport_id=>({vertiport_id,source:'physical',clock:'08:15'}),
    vertiportSchedule:async vertiport_id=>({vertiport_id,available:false,source:'physical',reason:'일정 미제공'})});
  await panel.showInfo('VP1');assert.match(panel.info.textContent,/일정 미제공/);
  assert.equal(panel.info.querySelector('tbody'),null);panel.destroy();
});

// 2026-12-09 sound plan, table 10.9. What the panel asks to be heard arrives at its document as events
// (shell/sound/cue.js); what a press makes is written on the button (shell/sound/press_cues.js).
test('the console asks to be heard opening; the card says nothing of its own, and only its close button carries a sound',async()=>{
  const heard=[];class Heard{constructor(type,init){this.detail=init?.detail;}}
  const document={...fakeDocument,body:new FakeElement('body'),defaultView:{CustomEvent:Heard},dispatchEvent:event=>{heard.push(event.detail);return true;}};
  const panel=new VertiportPanel({document,now:()=>now,api:{list:async()=>({vertiports:[record,{...record,id:'VP2',name:'잠실'}]}),weather:async()=>({})}});
  await panel.showInfo('VP1');
  const close=panel.info.querySelector('button[aria-label=버티포트 정보 닫기]');
  assert.equal(close.getAttribute('data-sound'),'ui.close','put away by the viewer, the card is heard closing');
  await panel.showInfo('VP2');panel.closeInfo();
  assert.deepEqual(heard,[],'shown by the pick on the map, replaced by another card, closed from code: nothing');
  await panel.showInfo('VP1');panel.open();
  assert.deepEqual(heard,[{reason:'window',kind:'ui.open'}],'only when the viewer has just asked (the reason says so to the player)');
  panel.open();assert.equal(heard.length,1,'a resource chosen on its layout redraws the console through open(): not an opening');
  panel.close();panel.destroy();assert.equal(heard.length,1,'closing is said by the window the console stands in');
  const source=readFileSync(new URL('../../../solutions/aam/integrated_operations/ui/operations/vertiport_panel.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/session\.action|ntf\.send|보고 초안 추가/);
});
