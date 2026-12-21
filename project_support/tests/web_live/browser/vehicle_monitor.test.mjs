// VehicleTwin's live monitoring: what the instruments are told, the page that draws them
// over the map, and the map's own ground.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {arrivals,instruments,monitorLink,monitoredAsset,streamBars} from '../../../../user_application/web/domains/uam/live_twinning/vehicle_monitor_model.js';
import {VehicleMonitorStudio} from '../../../../user_application/web/domains/uam/live_twinning/vehicle_monitor_studio.js';
import {OUTLINE_ALPHA,OUTLINE_CSS,OUTLINE_PX,TwinningMonitorMap} from '../../../../digital_twin/visualization/web/twinning_monitor_map.js';
import {TwinningPreview} from '../../../../digital_twin/visualization/web/twinning_map.js';

const read=name=>readFileSync(new URL(`../../../../user_application/web/domains/uam/live_twinning/${name}`,import.meta.url),'utf8');
const state=(patch={})=>({enabled:true,connected:true,transport:'mavlink_udp',port:14550,receive_hz:176.6,count:500,session_id:3,asset_id:'kp2a',
  sensors:{attitude:{status:'receiving'},acceleration:{status:'receiving'},gps:{status:'receiving'}},
  attitude:{roll_deg:-7.4,pitch_deg:-4.5,yaw_deg:-40},gps:{latitude_deg:37.54391,longitude_deg:127.07761,altitude_m:160.8},gps_height_above_start_m:40.8,
  vehicle:{groups:{ATTITUDE:{status:'receiving',hz:49.5},VFR_HUD:{status:'receiving',hz:9.7},HEARTBEAT:{status:'stale',hz:0},ESC_STATUS:{status:'receiving',hz:24.8}},
    rotors:[{id:'FL',rpm:2199,command_pct:82},{id:'FR',rpm:2219,command_pct:84},{id:'RL',rpm:null,command_pct:55},{id:'RR',rpm:4200,command_pct:null}],
    tilt:[{id:'L',deg:36},{id:'R',deg:null}],
    surfaces:[{id:'aileron_l',deg:-5.8},{id:'aileron_r',deg:5.7},{id:'ruddervator_l',deg:null},{id:'ruddervator_r',deg:31}],
    air:{airspeed_mps:23.3,groundspeed_mps:21.3,climb_mps:2,altitude_m:161.2},power:{battery_v:48,battery_a:81.4,battery_pct:80},
    navigation:{gps_satellites:16,relative_altitude_m:100.8}},...patch});

const thousandth=value=>value===null?null:Math.round(value*1000)/1000;

test('where the link stands is one word and a line',()=>{
  assert.deepEqual(monitorLink(null),{level:'unknown',label:'확인 중',detail:''});
  // The words are the settings page's for the same receiver (link_test_parts.js receiverStatus); where it listens is the tooltip.
  assert.deepEqual(monitorLink(state({enabled:false})),{level:'off',label:'수신 꺼짐',detail:'동기화 설정에서 수신 시작'});
  assert.deepEqual(monitorLink(state({connected:false})),{level:'waiting',label:'연결 대기',detail:'MAVLink (UDP), 포트 14550'});
  assert.deepEqual(monitorLink(state()),{level:'receiving',label:'수신 중 177 Hz',detail:'MAVLink (UDP), 포트 14550'});
  const quiet=state({sensors:{attitude:{status:'stale'}},vehicle:{groups:{ATTITUDE:{status:'stale',hz:0}}}});
  assert.deepEqual([monitorLink(quiet).level,monitorLink(quiet).label],['stale','수신 중단']);
  assert.deepEqual(monitorLink(state({sensors:{attitude:{status:'waiting'}},vehicle:null})),{level:'waiting',label:'센서 대기',detail:'MAVLink (UDP), 포트 14550'},
    'connected and not heard yet is not a stop');
  assert.match(monitorLink(state({transport:'jsonl_tcp'})).detail,/^JSON \(TCP\)/);
  assert.equal(monitorLink(state({receive_hz:0})).label,'수신 중','never 수신 중 0 Hz');
  for(const words of [monitorLink(state({enabled:false})),monitorLink(state())])assert.doesNotMatch(words.label+words.detail,/하세요|합니다/,'no sentences');
});

test('each instrument is given its figure, and nothing where nothing was received',()=>{
  const i=instruments(state());
  assert.deepEqual([i.roll,i.pitch,i.heading],[-7.4,-4.5,320],'a heading of -40 is 320');
  assert.deepEqual([i.airspeed,i.groundspeed,i.altitude,i.height,i.climb],[23.3,21.3,161.2,100.8,2]);
  assert.ok(Math.abs(i.climbShare-1/3)<1e-9);
  assert.deepEqual(i.rotors.map(rotor=>[rotor.id,rotor.rpm,rotor.command]),[['FL',2199,82],['FR',2219,84],['RL',null,55],['RR',4200,null]]);
  assert.ok(Math.abs(i.rotors[0].share-.733)<1e-9);assert.equal(i.rotors[2].share,null,'no speed is not zero speed');
  assert.equal(i.rotors[3].share,1,'past full scale the gauge is full, not wrapped');
  assert.deepEqual(i.tilt,{L:36,R:null});
  assert.deepEqual(i.surfaces.map(surface=>thousandth(surface.share)),[-.29,.285,null,1]);
  assert.deepEqual(i.battery,{volts:48,amps:81.4,percent:80});
  assert.deepEqual(i.gps,{latitude:37.54391,longitude:127.07761,satellites:16,fresh:true});
  // A JSON sender: the airframe as a whole, with the fix's own altitude and height above start.
  const whole=instruments(state({vehicle:null}));
  assert.deepEqual([whole.altitude,whole.height,whole.airspeed,whole.climb,whole.climbShare],[160.8,40.8,null,null,null]);
  assert.ok(whole.rotors.every(rotor=>rotor.rpm===null&&rotor.share===null));
  // An attitude that has stopped arriving is not shown as the present one.
  assert.deepEqual([instruments(state({sensors:{attitude:{status:'stale'}}})).roll,instruments(null).heading],[null,null]);
});

test('the streams are listed busiest first, and a quiet one has an empty bar',()=>{
  const bars=streamBars(state());
  assert.deepEqual(bars.map(bar=>bar.name),['ATTITUDE','ESC_STATUS','VFR_HUD','HEARTBEAT']);
  assert.deepEqual(bars.map(bar=>thousandth(bar.share)),[.99,.496,.194,0]);
  assert.equal(streamBars(state(),2).length,2);
  assert.deepEqual(streamBars(state({vehicle:null})).map(bar=>[bar.name,bar.share]),[['가속도',1],['자세',1],['GPS',1]]);
  assert.deepEqual(streamBars(null),[]);
});

test('the trace of arrivals moves only when messages arrive',()=>{
  let history=[];
  history=arrivals(history,null,state({count:100}));
  history=arrivals(history,state({count:100}),state({count:118}));
  history=arrivals(history,state({count:118}),state({count:118}));
  history=arrivals(history,state({count:118}),state({count:3,session_id:4}));
  assert.deepEqual(history,[0,18,0,0],'a new session starts its count over; that is not an arrival');
  assert.equal(arrivals(Array(40).fill(1),state({count:1}),state({count:2})).length,32);
});

test('the model drawn is the one the receiver was started with, else the KP-2A',()=>{
  const assets=[{asset_id:'a320',kind:'aircraft',uri:'/visual-assets/a'},{asset_id:'kp2a',kind:'aircraft',uri:'/visual-assets/k'},
    {asset_id:'tower',kind:'building',uri:'/visual-assets/t'},{asset_id:'ext',kind:'aircraft',uri:'https://elsewhere/x'}];
  assert.equal(monitoredAsset(assets,state({asset_id:'a320'})).asset_id,'a320');
  assert.equal(monitoredAsset(assets,state({asset_id:null})).asset_id,'kp2a');
  assert.equal(monitoredAsset(assets,state({asset_id:'tower'})).asset_id,'kp2a','only an aircraft of this library');
  assert.equal(monitoredAsset([],state()),null);
});

// ---- the page
const source=read('vehicle_monitor_studio.js'),css=read('vehicle_monitor.css');

test('the frame holds every place the page writes to, and nothing to operate but the view',()=>{
  const frame=source.slice(source.indexOf('const FRAME=`'),source.indexOf('`;\n\nconst signed'));
  const builders=source.slice(0,source.indexOf('const FRAME=`'));
  const named=new Set([...(frame+builders).matchAll(/data-vm="([a-z-]+)(?:\$\{id\})?"/g)].map(match=>match[1]));
  const wanted=[...source.matchAll(/this\.(?:write|part)\([`']([a-z-]+)/g)].map(match=>match[1]);
  assert.deepEqual([...new Set(wanted)].filter(key=>!named.has(key)),[]);
  assert.deepEqual([...frame.matchAll(/<button[^>]*data-view="([a-z]+)"/g)].map(match=>match[1]),['follow','top','free']);
  // The views and the way back to the first view: no control of the vehicle or of the receiver.
  assert.deepEqual([...frame.matchAll(/<button[^>]*?(?:data-view="([a-z]+)"|aria-label="([^"]+)")/g)].map(match=>match[1]??match[2]),['처음 시점으로','follow','top','free']);
  // Every figure on an instrument is at least 11 px: tapes are clipped to their windows, never scaled, and no type is set under 11.
  assert.deepEqual([...css.matchAll(/font-size:(\d+(?:\.\d+)?)px/g)].map(match=>Number(match[1])).filter(px=>px<11),[]);
  assert.equal((frame.match(/viewBox="0 0 (?:64|20|360) (?:220|42)" preserveAspectRatio="xMidYMid slice"/g)??[]).length,4);
  const dial=builders.slice(builders.indexOf('const rotorGauge'),builders.indexOf('const tiltDial'));
  assert.ok(dial.includes('data-vm="rotor-rpm-${id}"'));
  assert.doesNotMatch(dial,/<text/,'the figures of a dial are text over it, not drawing scaled with it');
  assert.doesNotMatch(source,/method:'(POST|PUT|DELETE)'/,'the page only reads');
  // Nothing moves for its own sake: every motion is a transition between two readings.
  assert.doesNotMatch(css,/animation:|@keyframes/);
  const eased=css.slice(css.indexOf('@media(prefers-reduced-motion:no-preference){'));
  assert.match(eased,/transition:transform 110ms linear/);
  assert.equal(css.slice(0,css.indexOf('@media(prefers-reduced-motion:no-preference){')).includes('transition'),false);
});

function page({answers={}}={}){
  const nodes={},asked=[],timers=[];
  const fetch=async path=>{asked.push(path);const answer=answers[path];const value=typeof answer==='function'?answer():answer;
    if(value instanceof Error)throw value;return {ok:true,json:async()=>value};};
  const s=new VehicleMonitorStudio({document:fakeDocument,window:{},host:new FakeElement('div'),fetch,style:async()=>{},
    setTimer:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;},clearTimer:timer=>{const at=timers.indexOf(timer);if(at>=0)timers.splice(at,1);}});
  // The frame itself is HTML for a browser to parse; here each named place is a node of its own.
  s.root=new FakeElement('div');s.part=key=>nodes[key]??=new FakeElement('div');
  const run=async()=>{const timer=timers.shift();await timer.fn();await new Promise(resolve=>setImmediate(resolve));};
  return {s,nodes,asked,timers,run};
}

test('each reading reaches its instrument, in the instrument\'s own terms',async()=>{
  const {s,nodes,run,asked}=page({answers:{'/api/twinning-test':state()}});
  s.activate();
  await run();
  assert.equal(asked[0],'/api/twinning-test');
  assert.equal(s.root.dataset.link,'receiving');
  // Where the link stands is the bar's chip: one short status, its tone, where it listens on hover.
  assert.deepEqual([nodes.link.textContent,nodes.link.getAttribute('data-tone'),nodes.link.getAttribute('title')],['수신 중 177 Hz','ok','MAVLink (UDP), 포트 14550']);
  assert.equal(nodes.heading.textContent,'320°');assert.equal(nodes['heading-tape'].style.transform,'translateX(-780.0px)');
  assert.equal(nodes.speed.textContent,'23.3');assert.equal(nodes['speed-tape'].style.transform,'translateY(203.2px)');
  assert.equal(nodes.altitude.textContent,'161');assert.equal(nodes.climb.textContent,'+2.0');
  assert.equal(nodes['climb-bar'].getAttribute('d'),'M10 110V76.7');
  assert.equal(nodes.horizon.style.transform,'rotate(7.40deg) translateY(-13.5px)','the horizon turns against the roll');
  assert.equal(nodes.roll.textContent,'-7.4°');assert.equal(nodes.groundspeed.textContent,'21.3 m/s');assert.equal(nodes.height.textContent,'100.8 m');
  assert.equal(nodes['rotor-rpm-FL'].textContent,'2,199');assert.equal(nodes['rotor-arc-FL'].style.strokeDasharray,'110.5 201.06');
  assert.equal(nodes['rotor-rpm-RL'].textContent,'—');assert.equal(nodes['rotor-arc-RL'].style.strokeDasharray,'0.0 201.06');
  assert.deepEqual([nodes['rotor-arc-FL'].getAttribute('data-live'),nodes['rotor-arc-RL'].getAttribute('data-live')],['true','false'],'no speed draws no arc, not even its cap');
  assert.equal(nodes['rotor-note-RL'].textContent,'출력 55 %');
  assert.equal(nodes['tilt-L'].textContent,'36°');assert.equal(nodes['tilt-mast-L'].style.transform,'rotate(36.0deg)');assert.equal(nodes['tilt-R'].textContent,'—');
  assert.deepEqual([nodes['tilt-mast-L'].getAttribute('data-live'),nodes['tilt-mast-R'].getAttribute('data-live')],['true','false'],'a hinge that reports nothing is not drawn standing at 0°');
  assert.equal(nodes['surface-aileron_l'].textContent,'-5.8°');assert.equal(nodes['surface-mark-aileron_l'].style.transform,'translateX(-8.7px)');
  assert.equal(nodes['surface-mark-ruddervator_l'].getAttribute('data-live'),'false');
  assert.equal(nodes['surface-ruddervator_l'].textContent,'—','no reading is a dash, not a dash in degrees');
  assert.equal(nodes['battery-percent'].textContent,'80 %');assert.equal(nodes['battery-detail'].textContent,'48.0 V, 81.4 A');
  assert.equal(nodes['battery-bar'].style.transform,'scaleX(0.800)');
  assert.equal(nodes.latitude.textContent,'37.54391°');assert.equal(nodes.satellites.textContent,'16');
  assert.equal(nodes.streams.children.length,4);assert.equal(nodes.note.hidden,true);
  s.destroy();
});

test('a receiver that is off is said so, and its instruments show no reading',async()=>{
  const {s,nodes,run}=page({answers:{'/api/twinning-test':state({enabled:false,connected:false,attitude:null,gps:null,vehicle:null,sensors:{}})}});
  s.activate();await run();
  assert.equal(s.root.dataset.link,'off');assert.equal(nodes.note.hidden,false);
  // Said once in the bar (the receiver is off) and once on the map (nothing is arriving), never as a sentence.
  assert.deepEqual([nodes.link.textContent,nodes.link.getAttribute('data-tone'),nodes.note.textContent],['수신 꺼짐','idle','수신 없음']);
  assert.equal(nodes.note.getAttribute('title'),'동기화 설정에서 수신 시작','what to do is on hover');
  assert.equal(nodes.heading.textContent,'—');assert.equal(nodes['heading-box'].getAttribute('data-live'),'false');
  assert.equal(nodes.speed.textContent,'—');assert.equal(nodes['rotor-rpm-FL'].textContent,'—');assert.equal(nodes['battery-percent'].textContent,'—');
  assert.deepEqual([nodes.roll.textContent,nodes.pitch.textContent],['—','—']);
  s.destroy();
});

test('it reads ten times a second while it is up, and asks nothing once it is left',async()=>{
  let closed=0;
  const {s,timers,run,asked}=page({answers:{'/api/twinning-test':state()}});
  s.activate();
  assert.equal(timers[0].ms,0);
  await run();
  assert.equal(timers[0].ms,100);
  s.map={close(){closed++;},update(){}};
  s.deactivate();
  assert.equal(timers.length,0);assert.equal(closed,1,'and the map is let go');assert.equal(s.map,null);
  const before=asked.length;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(asked.length,before);
  s.activate();assert.equal(timers.length,1,'coming back reads again');
  s.destroy();
});

test('a server that does not answer is said so, and an answer that comes after leaving is dropped',async()=>{
  const down=page({answers:{'/api/twinning-test':new Error('down')}});
  down.s.activate();await down.run();
  assert.equal(down.s.root.dataset.link,'error');
  // The chip says why; the map says, in its usual words, that nothing is arriving: not the same thing twice.
  assert.deepEqual([down.nodes.link.textContent,down.nodes.link.getAttribute('data-tone'),down.nodes.note.textContent,down.nodes.note.hidden],['연결 실패','danger','수신 없음',false]);
  assert.equal(down.nodes.link.getAttribute('title'),'서버 응답 없음');
  down.s.destroy();
  let release;const late=page({answers:{'/api/twinning-test':()=>new Promise(resolve=>{release=resolve;})}});
  late.s.activate();
  const reading=late.timers.shift().fn();
  await new Promise(resolve=>setImmediate(resolve));
  late.s.deactivate();release(state());await reading;
  assert.equal(late.s.state,null);assert.equal(late.timers.length,0);
});

test('without the map engine the instruments still work, and the page says the map is missing',async()=>{
  const {s,nodes,run}=page({answers:{'/api/twinning-test':state()}});
  s.activate();await run();
  assert.equal(s.map,null);assert.match(nodes['map-status'].textContent,/지도 엔진/);
  assert.equal(nodes.heading.textContent,'320°');
  s.destroy();
});

// ---- the page in the studio's frame (DESIGN.md "바깥과 안"), built from its own FRAME
// The fake DOM has no HTML parser: this reads the little HTML the page writes (tags, attributes, text).
function parseInto(document,parent,html){
  const voids=new Set(['input','br','img','hr']),stack=[parent];
  for(const [,closing,tag,attributes,selfClosing,text] of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g)){
    const top=stack.at(-1);
    if(text!==undefined){if(text.trim())top.append(text.trim());continue;}
    if(closing){stack.pop();continue;}
    const node=document.createElement(tag.toLowerCase());
    for(const [,name,value=''] of attributes.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)){
      node.setAttribute(name,value);
      if(name.startsWith('data-'))node.dataset[name.slice(5).replace(/-([a-z])/g,(_,letter)=>letter.toUpperCase())]=value;
    }
    top.append(node);
    if(!selfClosing&&!voids.has(tag.toLowerCase()))stack.push(node);
  }
}
function framed({studioFrame=true,width=0}={}){
  const events=[],timers=[];
  const document={...fakeDocument,dispatchEvent:event=>events.push(event),
    createElement:tag=>{
      const node=new FakeElement(tag);node.clientWidth=width;
      Object.defineProperty(node,'innerHTML',{set(html){node.replaceChildren();parseInto(document,node,html);}});
      Object.defineProperty(node,'firstElementChild',{get(){return node.children[0]??null;}});
      return node;
    },
    createElementNS:(_space,tag)=>document.createElement(tag)};
  const host=document.createElement('div'),views=document.createElement('div'),tools=document.createElement('div');
  let scenes=0;
  if(studioFrame)host.studioFrame={views,tools,key:'vehicle_monitor',scene:()=>{scenes++;}};
  const fetch=async()=>({ok:true,json:async()=>state({enabled:false,connected:false,sensors:{},vehicle:null,attitude:null,gps:null})});
  const s=new VehicleMonitorStudio({document,window:{},host,fetch,style:async()=>{},
    setTimer:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;},clearTimer:timer=>{const at=timers.indexOf(timer);if(at>=0)timers.splice(at,1);}});
  const run=async()=>{const timer=timers.shift();await timer.fn();await new Promise(resolve=>setImmediate(resolve));};
  return {s,views,tools,events,run,scenes:()=>scenes};
}

test('in the studio frame the map fills the page: the bar holds the view and the link; the instruments float, open, and shut',async()=>{
  const {s,views,tools,events,run,scenes}=framed();
  await s.start();await run();
  assert.equal(scenes(),1,'the page asks for the whole place under the bar');
  assert.equal(s.root.querySelector('.vm-bar'),null,'no second bar inside the page');
  assert.deepEqual(views.children.map(node=>node.className),['adt-seg vm-views']);
  assert.deepEqual(views.querySelectorAll('button').map(button=>button.textContent),['추적','위에서','자유']);
  const toggles=tools.querySelectorAll('.adt-float-toggle');
  assert.deepEqual(toggles.map(node=>node.title),['자세와 속도','고도와 상승률','추진, 조종면, 전원','수신 항목']);
  // The receiving state is said once in the bar, and the map says once, in its middle, that nothing arrives.
  const chip=tools.querySelector('.vm-link');
  assert.deepEqual([chip.textContent,chip.getAttribute('data-tone')],['수신 꺼짐','idle']);
  assert.deepEqual([s.part('note').textContent,s.part('note').hidden],['수신 없음',false]);
  assert.equal(s.root.querySelectorAll('.vm-link').length,0);
  // The flight instruments are what the page is for: open at first. The streams heard are a button away.
  assert.deepEqual(['flight','height','drive','heard'].map(id=>s.panels.isOpen(id)),[true,true,true,false]);
  assert.equal(s.panels.panels.get('drive').dock,'bottom');
  toggles[2].click();assert.equal(s.panels.isOpen('drive'),false);
  toggles[2].click();assert.equal(s.panels.isOpen('drive'),true);
  // No panel repeats its name inside it.
  assert.equal(s.panels.panels.get('flight').body.querySelectorAll('h3').length,0);
  // The heading tape stays on the map, at its top centre.
  assert.ok(s.root.querySelector('.vm-stage').querySelector('.vm-heading'));
  // The map's credits are handed to the studio's 출처 with the Cesium ion logo, not drawn on the map.
  const credits=events.findLast(event=>event.type==='aerodt-credits').detail;
  assert.deepEqual([credits.owner,credits.shown,credits.ion],['vehicle_monitor',true,true]);
  assert.equal(credits.nodes[0],s.creditBox);assert.equal(s.root.querySelectorAll('[data-vm=credit]').length,0);
  s.destroy();
  assert.deepEqual([views.children.length,tools.children.length],[0,0],'leaving takes its parts out of the bar');
  assert.equal(events.at(-1).detail.shown,false);
});

test('on a map too narrow for two side panels the attitude is the one that stands, and the bar keeps its order',async()=>{
  const {s,tools,run}=framed({width:776});
  await s.start();await run();
  assert.deepEqual(tools.querySelectorAll('.adt-float-toggle').map(node=>node.title),['자세와 속도','고도와 상승률','추진, 조종면, 전원','수신 항목']);
  assert.deepEqual(['flight','height','drive','heard'].map(id=>s.panels.isOpen(id)),[true,false,true,false]);
  s.destroy();
});

test('without the studio the view and the link stand in a bar of the page\'s own',async()=>{
  const {s,run}=framed({studioFrame:false});
  await s.start();await run();
  const bar=s.root.children[0];
  assert.equal(bar.className,'vm-bar');
  assert.ok(bar.querySelector('.vm-views')&&bar.querySelector('.adt-float-toggles')&&bar.querySelector('.vm-link'));
  s.destroy();
});

// ---- the map's ground
function monitorMap(sample){
  const C={Cartographic:{fromDegrees:(longitude,latitude)=>({longitude,latitude})},sampleTerrainMostDetailed:()=>assert.fail('asked the engine')};
  const sampled=[],map=new TwinningMonitorMap(C,{},()=>{},{sampleTerrain:async(terrain,points)=>{sampled.push(points[0]);return [sample()];}});
  let posed=0,recentred=0;
  map.applyPose=()=>{posed++;};map.recenter=()=>{recentred++;};
  map.widget={};map.terrain={};
  return {map,sampled,counts:()=>[posed,recentred]};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('the monitoring map is the test map with a ground of its own, and follows the vehicle',()=>{
  assert.ok(TwinningMonitorMap.prototype instanceof TwinningPreview);
  assert.equal(new TwinningPreview({},{}).ground(),0,'the flat map stands on the ellipsoid');
  const {map}=monitorMap(()=>({height:51}));
  assert.equal(map.view,'follow');
});

test('the ground is the terrain under the first fix, asked once and not from what is drawn',async()=>{
  const {map,sampled,counts}=monitorMap(()=>({height:51.4}));
  assert.equal(map.ground(),0,'before any fix');
  map.gpsState={session:7,position:{longitude:127.077,latitude:37.5435,height:0},track:[{longitude:127.077,latitude:37.5435,height:0}]};
  assert.equal(map.ground(),0,'until the terrain answers');
  await settle();
  assert.equal(map.ground(),51.4);assert.deepEqual(counts(),[1,1],'the vehicle is set on it and the view brought back');
  // The trail keeps only the recent part of the way: its first point moving on is not a new start.
  map.gpsState={session:7,position:{longitude:127.09,latitude:37.55,height:80},track:[{longitude:127.08,latitude:37.545,height:40}]};
  map.ground();await settle();
  assert.equal(sampled.length,1);
  map.view='free';
  map.gpsState={session:8,position:{longitude:126.9,latitude:37.5,height:0},track:[{longitude:126.9,latitude:37.5,height:0}]};
  map.ground();await settle();
  assert.equal(sampled.length,2,'a new session starts from its own ground');
  assert.deepEqual(counts(),[2,1],'a view the operator set free is left where it is');
});

test('the vehicle is drawn at the height above take-off it reports, else above the first fix heard',()=>{
  const {map}=monitorMap(()=>({height:0}));
  map.terrain=null;map.updateOthers=()=>{};
  const fix=(at,patch)=>({session_id:1,sensors:{gps:{status:'receiving'}},gps:{latitude_deg:37.5,longitude_deg:127,altitude_m:160,observed_at_unix_ms:at},gps_height_above_start_m:12,...patch});
  const told=fix(1,{vehicle:{navigation:{relative_altitude_m:100.8}}});
  map.update(told);
  assert.equal(map.gpsState.position.height,100.8);
  assert.equal(told.gps_height_above_start_m,12,'what was received is not written over');
  map.update(fix(2,{vehicle:{navigation:{relative_altitude_m:null}}}));
  assert.equal(map.gpsState.position.height,12);
  map.update(fix(3,{vehicle:null}));
  assert.equal(map.gpsState.position.height,12,'a JSON sender has only the receiver\'s figure');
});

// A camera that records where it is told to hang; frames are tagged objects.
function followingMap(view='follow'){
  const calls=[],IDENTITY={frame:'world'};
  const camera={transform:IDENTITY,position:{x:30,y:-40,z:20},positionWC:{x:0,y:0,z:0},
    lookAtTransform(transform,offset){calls.push(['hang',transform,offset]);this.transform=transform;if(offset)this.position=offset;},
    lookAt(target,hpr){calls.push(['look',target,hpr]);this.transform={frame:'enu',at:target};}};
  const controller={enableInputs:true,minimumZoomDistance:.1,maximumZoomDistance:Infinity};
  const C={Matrix4:Object.assign(function(){},{IDENTITY,equals:(a,b)=>a===b,inverseTransformation:()=>({}),multiplyByPoint:()=>({x:-5,y:-5,z:5})}),
    Transforms:{eastNorthUpToFixedFrame:at=>({frame:'enu',at})},Cartesian3:Object.assign(function(){},{clone:(from,to)=>Object.assign(to,from)}),
    HeadingPitchRange:function(heading,pitch,range){Object.assign(this,{heading,pitch,range});}};
  const map=new TwinningMonitorMap(C,{},()=>{},{});
  map.widget={scene:{camera,screenSpaceCameraController:controller,requestRender(){}}};
  map.view=view;map.sourceRadius=8.7;map.range=52;map.center={id:'here'};
  return {map,camera,controller,calls,IDENTITY};
}

test('following, the camera turns and zooms round the vehicle and keeps where it was left as the vehicle moves',()=>{
  const {map,camera,calls}=followingMap();
  map.recenter();
  assert.deepEqual(calls.at(-1)[0],'look');assert.equal(calls.at(-1)[1],map.center);
  assert.equal(camera.transform.at,map.center,'the camera is held in the vehicle\'s own frame, so a drag orbits it');
  // The operator turned round and came closer; the vehicle then moved on.
  const left={x:3,y:-12,z:4};camera.position=left;
  const before=map.center;map.center={id:'there'};
  map.followPosition(before);
  const [what,frame,offset]=calls.at(-1);
  assert.equal(what,'hang');assert.deepEqual(frame,{frame:'enu',at:map.center});
  assert.deepEqual({...offset},{x:3,y:-12,z:4});assert.notEqual(offset,left,'a copy, not the camera\'s own vector');
  // Coming from a view that was not holding it, the offset is measured from the last place.
  camera.transform=map.C.Matrix4.IDENTITY;map.followPosition(map.center);
  assert.deepEqual(calls.at(-1)[2],{x:-5,y:-5,z:5});
});

test('the other views let go of the vehicle and keep their own way of moving',()=>{
  const {map,calls,IDENTITY,controller}=followingMap();
  map.limitZoom();
  assert.ok(Math.abs(controller.minimumZoomDistance-8.7*1.4)<1e-9,'not into the airframe');
  assert.ok(Math.abs(controller.maximumZoomDistance-8.7*150)<1e-9);
  map.setView('free');
  assert.deepEqual(calls[0],['hang',IDENTITY,undefined],'let go where the camera is');
  assert.equal(calls.length,1,'and not moved');
  assert.deepEqual([controller.minimumZoomDistance,controller.maximumZoomDistance],[.1,Infinity]);
  const looked=()=>calls.filter(call=>call[0]==='look').at(-1);
  map.setView('top');
  assert.equal(looked()[2].pitch,-Math.PI/2,'from above is the map\'s own view');
  assert.deepEqual(calls.at(-1),['hang',IDENTITY,undefined],'and it does not hold the camera');
  map.setView('follow');
  assert.equal(looked()[2].pitch,-.5);assert.equal(calls.at(-1)[0],'look','following holds it');
  assert.ok(controller.minimumZoomDistance>1);
});

test('the vehicle is drawn with a thin light edge, where the engine can draw one',()=>{
  const {map}=followingMap();
  const scene=map.widget.scene;
  scene.context={stencilBuffer:true};scene.msaaSamples=4;scene.postProcessStages={fxaa:{enabled:false}};
  map.C.Color={fromCssColorString:css=>({css,withAlpha:alpha=>({css,alpha})})};
  map.model={};
  map.outline();
  assert.deepEqual(map.model.silhouetteColor,{css:OUTLINE_CSS,alpha:OUTLINE_ALPHA});
  assert.equal(map.model.silhouetteSize,OUTLINE_PX);
  assert.equal(OUTLINE_CSS,'#9bdde8','the shell\'s hover colour');
  assert.equal(scene.msaaSamples,1,'with multisampling the edge floods the wings');
  assert.equal(scene.postProcessStages.fxaa.enabled,true,'the edges are smoothed another way');
  scene.context={stencilBuffer:false};map.model={};map.outline();
  assert.equal('silhouetteSize' in map.model,false,'no stencil, no edge');
});

test('a height that cannot be right, or one that arrives for a map already closed, is not used',async()=>{
  const wild=monitorMap(()=>({height:-54197}));
  wild.map.gpsState={session:1,position:{longitude:127,latitude:37.5,height:0},track:[]};
  wild.map.ground();await settle();
  assert.equal(wild.map.ground(),0);
  const closed=monitorMap(()=>({height:40}));
  closed.map.gpsState={session:1,position:{longitude:127,latitude:37.5,height:0},track:[]};
  closed.map.ground();closed.map.generation++;await settle();
  assert.equal(closed.map.startGround,0);
  const flat=monitorMap(()=>({height:40}));
  flat.map.terrain=null;flat.map.gpsState={session:1,position:{longitude:127,latitude:37.5,height:0},track:[]};
  assert.equal(flat.map.ground(),0);await settle();assert.equal(flat.sampled.length,0,'without terrain the ground is the ellipsoid');
});
