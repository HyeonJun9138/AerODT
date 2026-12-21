import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {statusLabel,statusTone,frdToPreviewQuaternion,TwinningTestPanel,newOperationId,errorLine,receiverKey} from '../../../solutions/aam/integrated_operations/ui/live_twinning/twinning_test_panel.js';

test('connection is distinct from fresh sensor reception',()=>{
 // The status words of the 동기화 설정 page's chip; 시험 모드 is said by its own switch, not again by the chip.
 assert.equal(statusLabel({enabled:false}),'수신 꺼짐');
 assert.equal(statusLabel({enabled:false,armed:true}),'수신 꺼짐');
 assert.match(statusLabel({enabled:true,connected:true,status:'stale'}),/수신 중단/);
 assert.match(statusLabel({enabled:true,connected:false}),/연결 대기/);
 assert.equal(statusLabel({enabled:true,connected:true,sensors:{attitude:{status:'waiting'}}}),'센서 대기');
 assert.deepEqual([{enabled:false},{enabled:true,connected:false},{enabled:true,connected:true,sensors:{attitude:{status:'receiving'}}},
  {enabled:true,connected:true,sensors:{attitude:{status:'stale'}}}].map(statusTone),['idle','caution','ok','caution']);
});
test('default fetch retains the browser global receiver',async()=>{
 const saved=globalThis.fetch;
 globalThis.fetch=function(){assert.equal(this,globalThis);return Promise.resolve({ok:true,json:async()=>({enabled:false})});};
 try{assert.equal((await new TwinningTestPanel().api()).enabled,false);}finally{globalThis.fetch=saved;}
});
test('FRD to right-handed X forward Y left Z up uses a basis change',()=>{
 assert.deepEqual(frdToPreviewQuaternion([1,0,0,0]),[1,0,-0,-0]);
 assert.deepEqual(frdToPreviewQuaternion([.5,.5,.5,.5]),[.5,.5,-.5,-.5]);
});

test('pagehide cancels a pending start even before enabled response',async()=>{
 let sent;const panel=new TwinningTestPanel({beacon:(url,body)=>{sent={url,body};}});
 panel.operationId='pending-start';panel.state={enabled:false};panel.pageHidden();
 assert.equal(sent.url,'/api/twinning-test/stop');
 assert.equal(JSON.parse(await sent.body.text()).operation_id,'pending-start');
});
test('operation IDs also work on LAN HTTP where randomUUID is unavailable',()=>{
 assert.match(newOperationId({getRandomValues:a=>a.fill(15)}),/^[a-f0-9]{32}$/);
});

test('concurrent preview imports create only the most recent selected asset',async()=>{
 let resolve,created=0;const shown=[];
 const pending=new Promise(r=>resolve=r);
 const panel=new TwinningTestPanel({loadPreview:()=>pending});
 const nodes={asset:{value:'a'},preview:{},'engine-credit':{},credit:{},'model-status':{}};
 panel.$=key=>nodes[key];panel.assets=[{asset_id:'a'},{asset_id:'b'}];panel.buttons=()=>{};
 const saved=globalThis.Cesium;globalThis.Cesium={};
 try{
  const a=panel.showAsset();nodes.asset.value='b';const b=panel.showAsset();
  resolve({TwinningPreview:class{constructor(){created++;}async show(a){shown.push(a.asset_id);}}});
  await Promise.all([a,b]);assert.equal(created,1);assert.deepEqual(shown,['b']);
 }finally{globalThis.Cesium=saved;}
});

test('sensor freshness is independent and missing GPS is not a zero fix',()=>{
 const p=new TwinningTestPanel();p.state={status:'receiving',sensors:{gps:{status:'waiting'},attitude:{status:'stale'}}};
 assert.equal(p.sensorStatus('gps'),'waiting');assert.equal(p.sensorStatus('attitude'),'stale');
});
test('map receives full snapshot and mount alignment',()=>{
 let received;const p=new TwinningTestPanel();p.state={gps:{latitude_deg:37}};p.$=()=>({value:'90'});p.preview={update:(...args)=>received=args};p.applyPose();assert.deepEqual(received,[p.state,90]);
});
test('history uses GET and is not requested more often than once per second',async()=>{
 const calls=[];const p=new TwinningTestPanel({fetch:async(url,opts)=>{calls.push([url,opts]);return {ok:true,json:async()=>({session_id:1,rows:[],now_s:10})};}});p.renderHistory=()=>{};
 await p.pollHistory(1000);await p.pollHistory(1500);await p.pollHistory(2001);
 assert.equal(calls.length,2);assert.equal(calls[0][0],'/api/twinning-test/history');assert.equal(calls[0][1].method,'GET');
});

test('GPS-only reception is reported as sensor reception, not attitude',()=>{
 const label=statusLabel({enabled:true,connected:true,status:'waiting',sensors:{gps:{status:'receiving'},attitude:{status:'waiting'}}});
 assert.equal(label,'수신 중');assert.doesNotMatch(label,/자세/);
});
test('a poll started before stop cannot restore stale enabled state',async()=>{
 let release;const pending=new Promise(r=>release=r);const p=new TwinningTestPanel();p.dialog={};p.state={enabled:true};p.$=()=>({value:'a'});p.buttons=()=>{};p.paint=()=>{};p.applyPose=()=>{};p.pollHistory=()=>{};
 p.api=async action=>action==='stop'?{enabled:false}:pending;
 const poll=p.poll(0);await p.control('stop');release({enabled:true,asset_id:'a'});await poll;clearTimeout(p.timer);
 assert.equal(p.state.enabled,false);
});

import {FakeElement,fakeDocument} from './fake_dom.mjs';
function monitorFixture(){const nodes={};const p=new TwinningTestPanel({document:fakeDocument});p.dialog={};p.$=key=>nodes[key]??(nodes[key]=new FakeElement('div'));p.buttons=()=>{};return {p,nodes};}
test('waiting sensors show missing values while actual GPS height remains signed',()=>{
 const {p,nodes}=monitorFixture();p.state={enabled:true,connected:true,session_id:4,status:'receiving',gps:{latitude_deg:37.5,longitude_deg:127,altitude_m:90,altitude_reference:'msl',horizontal_accuracy_m:3},gps_height_above_start_m:-10,gps_origin_altitude_m:100,sensors:{gps:{status:'receiving'},attitude:{status:'waiting'},acceleration:{status:'waiting'}}};p.paint();
 assert.match(nodes['attitude-values'].textContent,/^롤\t—°\n피치\t—°\n요\t—°$/);assert.match(nodes['gps-values'].textContent,/-10.0 m/);assert.match(nodes['gps-values'].textContent,/90.0 m MSL/);assert.equal(nodes['attitude-status'].dataset.status,'waiting');assert.equal(nodes['horizon-wait'].textContent,'센서 대기');
});
test('history chart never extends stopped samples to the present',()=>{
 const {p,nodes}=monitorFixture();p.history={now_s:100,rows:[{time_s:50,attitude:[1,2,3]},{time_s:51,attitude:[2,3,4]},{time_s:80,attitude:[4,5,6]}]};p.renderHistory();
 const paths=nodes['attitude-chart'].querySelectorAll('path').filter(n=>n.getAttribute('fill')==='none');assert.equal(paths.length,3);assert.match(paths[0].getAttribute('d'),/^M93.00 .*L99.10 .*M276.00 /);assert.doesNotMatch(paths[0].getAttribute('d'),/398.00/);
 assert.equal(nodes['acceleration-chart'].textContent,'실제 센서 샘플 대기');
});

test('flow pulse advances only on a new accepted count while receiving',()=>{
 const {p,nodes}=monitorFixture();p.state={enabled:true,connected:true,count:5,sensors:{attitude:{status:'receiving',age_seconds:.2}},status:'receiving'};p.paint();
 assert.equal(nodes['flow-nodes'].dataset.pulse,'none');p.state.count=6;p.paint();assert.equal(nodes['flow-nodes'].dataset.pulse,'a');p.paint();assert.equal(nodes['flow-nodes'].dataset.pulse,'a');
 p.state.sensors.attitude.status='stale';p.paint();assert.equal(nodes['flow-nodes'].dataset.pulse,'none');assert.match(nodes['attitude-status'].textContent,/0.2s/);
});
test('history chart shows the actual 60 second time axis',()=>{
 const {p,nodes}=monitorFixture();p.history={now_s:100,rows:[{time_s:99,attitude:[1,2,3]}]};p.renderHistory();assert.match(nodes['attitude-chart'].textContent,/-60s/);assert.match(nodes['attitude-chart'].textContent,/-30s/);assert.match(nodes['attitude-chart'].textContent,/지금/);
});

test('GPS with unavailable relative altitude is not labelled as a valid map position',()=>{
 const {p,nodes}=monitorFixture();p.state={enabled:true,connected:true,sensors:{gps:{status:'receiving'}},gps_height_above_start_m:null};p.paint();assert.match(nodes['gps-map-status'].textContent,/고도 기준/);assert.doesNotMatch(nodes['gps-map-status'].textContent,/GPS 수신 중/);
});

test('the sender row appears only when there is a choice to make',()=>{
 const {p,nodes}=monitorFixture();
 p.state={enabled:true,connected:true,sensors:{},devices:[],selected_device:null};p.paint();
 assert.equal(nodes.devices.hidden,true,'no senders, no row');
 p.state.devices=[{device_id:'phone_A',status:'receiving',connected:true,count:12}];
 p.state.selected_device='phone_A';p.paint();
 assert.equal(nodes.devices.hidden,true,'one sender is not a choice');
 p.state.devices.push({device_id:'sim_B',status:'stale',connected:true,count:3});
 p.paint();
 assert.equal(nodes.devices.hidden,false);
 const chips=nodes.devices.children;
 assert.equal(chips.length,2);
 assert.equal(chips[0].textContent,'phone_A');
 assert.equal(chips[0].getAttribute('aria-pressed'),'true','the chosen one is marked');
 assert.equal(chips[1].getAttribute('aria-pressed'),'false');
 assert.equal(chips[1].dataset.status,'stale');
 // A sender that dropped its socket reads differently from one gone quiet.
 p.state.devices[1].connected=false;p.paint();
 assert.equal(nodes.devices.children[1].dataset.status,'gone');
});

test('picking a sender asks the receiver to follow it, and never twice',async()=>{
 const {p,nodes}=monitorFixture();
 const sent=[];p.control=async(action,body)=>{sent.push([action,body]);return true;};
 p.state={enabled:true,connected:true,sensors:{},selected_device:'phone_A',
  devices:[{device_id:'phone_A',status:'receiving',connected:true},
           {device_id:'sim_B',status:'receiving',connected:true}]};
 p.paint();
 await nodes.devices.children[1].onclick();
 assert.deepEqual(sent,[['select',{device_id:'sim_B'}]]);
 // Choosing the one already chosen changes nothing, so it asks nothing.
 await nodes.devices.children[0].onclick();
 assert.equal(sent.length,1);
});

test('what went wrong is one short line of the screen\'s words; the receiver\'s own words are kept for the tooltip',()=>{
 assert.equal(errorLine('already_listening'),'이미 수신 중');
 assert.equal(errorLine('port_must_be_1024_to_65535'),'포트는 1024~65535');
 assert.equal(errorLine('fresh_attitude_required'),'자세 수신 중에만 기준 설정');
 assert.equal(errorLine("[Errno 10048] error while attempting to bind on address ('0.0.0.0', 5005)"),'포트 열기 실패');
 assert.equal(errorLine("Expected 4 octets in '10.0.0'"),'수신 IP 확인 필요');
 assert.equal(errorLine('The operation was aborted due to timeout'),'수신부 응답 없음');
 assert.equal(errorLine('Failed to fetch'),'수신부 응답 없음');
 assert.equal(errorLine('모델 목록 수신 실패'),'모델 목록 수신 실패','already the screen\'s words');
 assert.equal(errorLine('toString'),'수신부 요청 실패','a code it does not know is not looked up on the object');
 assert.equal(errorLine(''),'');
 assert.equal(receiverKey(null),'');
 assert.notEqual(receiverKey({enabled:false,port:5005}),receiverKey({enabled:true,port:5005}));
});

test('an error stays on screen through the readings after it, until what it was about has passed',async()=>{
 const {p,nodes}=monitorFixture();
 p.paint=()=>{};p.applyPose=()=>{};p.pollHistory=()=>{};
 const off={enabled:false,connected:false,host:'0.0.0.0',port:5005,transport:'jsonl_tcp',session_id:1,sensors:{}};
 let answer=off,refusal=null;
 p.api=async action=>{
  if(action){if(refusal)throw Error(refusal);return answer instanceof Error?off:answer;}
  if(answer instanceof Error)throw answer;return answer;
 };
 const poll=async()=>{await p.poll(p.generation);clearTimeout(p.timer);};
 p.state=off;p.$('asset').value='kp2a';
 // A start the system refuses (the port is taken): said once, and still said after the readings that follow it.
 refusal="[Errno 10048] error while attempting to bind on address ('0.0.0.0', 5005)";
 assert.equal(await p.control('start',{host:'0.0.0.0',port:5005,asset_id:'kp2a'}),false);
 assert.equal(nodes.error.textContent,'포트 열기 실패');assert.match(nodes.error.title,/Errno 10048/);
 await poll();await poll();await poll();
 assert.equal(nodes.error.textContent,'포트 열기 실패','the readings that follow do not wipe it');
 // The receiver is now another one (started from elsewhere): what the error was about has passed.
 answer={...off,enabled:true,asset_id:'kp2a'};await poll();
 assert.equal(nodes.error.textContent,'');assert.equal(p.failure,null);
 // A refusal in the receiver's own code is said in the screen's words; an action that goes through clears it.
 refusal='fresh_attitude_required';await p.control('calibrate');
 assert.equal(nodes.error.textContent,'자세 수신 중에만 기준 설정');
 await poll();assert.equal(nodes.error.textContent,'자세 수신 중에만 기준 설정');
 refusal=null;assert.equal(await p.control('stop'),true);
 assert.equal(nodes.error.textContent,'');
 // A receiver that does not answer is said until it answers again.
 answer=new TypeError('Failed to fetch');await poll();
 assert.equal(nodes.error.textContent,'수신부 응답 없음');assert.equal(nodes.error.title,'Failed to fetch');
 assert.equal(nodes.status.textContent,'연결 실패');assert.equal(nodes.status.dataset.tone,'danger');
 await poll();assert.equal(nodes.error.textContent,'수신부 응답 없음');
 answer=off;await poll();
 assert.equal(nodes.error.textContent,'');
});

test('a receiver that does not answer when the frame opens still gets its model drawn',async()=>{
 const nodes={},shown=[];
 const p=new TwinningTestPanel({document:fakeDocument,
  fetch:async url=>{if(url==='/api/visual-assets')return {ok:true,json:async()=>({assets:[{asset_id:'kp2a',kind:'aircraft',uri:'/visual-assets/kp2a.glb'}]})};throw new TypeError('Failed to fetch');},
  loadPreview:async()=>({TwinningPreview:class{show(asset){shown.push(asset.asset_id);}close(){}}})});
 Object.assign(p,{frame:()=>new FakeElement('div'),attach(){},present(){},detach(){},preferredAsset:()=>'kp2a',place:(_d,key)=>nodes[key]??(nodes[key]=new FakeElement('div'))});
 const saved=globalThis.Cesium;globalThis.Cesium={};
 try{
  await p.open();await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(nodes.error.textContent,'수신부 응답 없음','the receiver\'s silence is said');
  assert.deepEqual(shown,['kp2a'],'and the model is drawn without waiting for it');
 }finally{p.teardown();globalThis.Cesium=saved;}
});

// ---- the dialog's frame (기체 연결 시험), its words and its stylesheet
import {readFileSync} from 'node:fs';
const web=name=>readFileSync(browserResourceFile('/static/'+name),'utf8');
const source=web('domains/uam/live_twinning/twinning_test_panel.js'),css=web('twinning_test_panel.css'),tokens=web('design_system/tokens.css');
const dialogFrame=source.slice(source.indexOf('  frame(){'),source.indexOf('  listCredits(d){'));

test('the dialog is named for what it is, and speaks in short Korean names with the explanations in tooltips',()=>{
 assert.match(dialogFrame,/aria-label','기체 연결 시험'/);assert.match(dialogFrame,/<h2 class="tt-title" tabindex="-1" autofocus>기체 연결 시험<\/h2>/);
 // What stands on screen (text, tooltips, names for screen readers): English only for acronyms and units.
 const template=dialogFrame.slice(dialogFrame.indexOf('d.innerHTML=`')+13,dialogFrame.lastIndexOf('`;'));
 const shown=template.replace(/<svg[\s\S]*?<\/svg>|\$\{[^`]*?\)\}|<[a-z0-9]+(?:\s[^>]*)?>|<\/[a-z0-9]+>/gi,match=>{
  const said=[...match.matchAll(/(?:title|aria-label)="([^"]*)"/g)].map(m=>m[1]).join(' ');return ` ${said} `;});
 assert.match(shown,/시험 모드/);assert.match(shown,/연결 설정/);
 const english=[...shown.matchAll(/(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9.²/]*/g)].map(m=>m[0]);
 assert.deepEqual(english.filter(word=>!/^(GPS|TCP|IP|IPv4|LAN|PC|FRD|m\/s²|X|Y|Z)$/.test(word)),[]);
 for(const old of ['AERODT','SENSOR MONITOR','ISOLATED','Test Mode','GPS POSITION','DATA PATH','PACKET RATE','THROUGHPUT','ACCEPTED','ROLL','PITCH','YAW','Body FRD'])
  assert.equal(source.includes(old),false,old);
 // No sentence stands on screen: the one about the receiving address is the address field's tooltip.
 assert.doesNotMatch(shown,/습니다|하세요|세요\./);
 assert.match(dialogFrame,/data-tt="host"[^>]*title="0\.0\.0\.0: 이 PC의 모든 IPv4 주소[^"]*"/);
 // The way out says it stops the receiver, on hover.
 assert.match(dialogFrame,/data-tt="close" aria-label="닫기" title="닫고 수신 중지"/);
});

test('the dialog writes its readings in the same words as the 동기화 설정 page',()=>{
 const {p,nodes}=monitorFixture();
 p.state={enabled:true,connected:true,peer:'10.0.0.7:51234',age_seconds:.21,count:40,receive_hz:20,receive_bytes_per_second:2048,sequence_gaps:1,received_bytes:9000,errors:0,
  raw:{seq:39},attitude:{roll_deg:1.5,pitch_deg:-2,yaw_deg:90},applied_rpy_deg:[1.5,-2,0],acceleration:{x_mps2:.1,y_mps2:0,z_mps2:-9.81,includes_gravity:true},
  gps:{latitude_deg:37.5,longitude_deg:127,altitude_m:40},gps_height_above_start_m:0,sensors:{attitude:{status:'receiving'},gps:{status:'receiving'}}};
 p.paint();
 assert.deepEqual([nodes.status.textContent,nodes.status.dataset.tone],['수신 중','ok']);
 assert.deepEqual(nodes.metrics.children.map(cell=>cell.children[0].textContent),['수신율','처리량','수락','순번 / 누락','수신 바이트','오류']);
 assert.equal(nodes['attitude-values'].textContent,'롤\t1.5°\n피치\t-2.0°\n요\t90.0°');
 assert.equal(nodes.applied.textContent,'모델 적용 1.5° / -2.0° / 0.0°');
 assert.equal(nodes['acceleration-frame'].textContent,'FRD, m/s², 중력 포함');
 // The GPS figures have Korean names too (the accuracy was 'H / V').
 assert.deepEqual(nodes['gps-values'].children.filter(node=>node.tagName==='DT').map(node=>node.textContent),
  ['위도','경도','수신 고도','시작점 대비 높이','최초 기준 고도','수평 / 수직 정확도']);
 // The map's word is short; what it means for where the model stands is its tooltip.
 assert.deepEqual([nodes['gps-map-status'].textContent,nodes['gps-map-status'].title],['GPS 수신 중','첫 유효 GPS 고도를 지면으로 둠']);
 // Who is sending and when; off and waiting are the chip's to say.
 assert.equal(nodes['flow-state'].textContent,'10.0.0.7:51234, 마지막 패킷 0.2초 전');
 // A sensor gone quiet is said in the chip's own word for it.
 p.state={...p.state,sensors:{attitude:{status:'stale',age_seconds:4.2},gps:{status:'receiving'}}};p.paint();
 assert.equal(nodes['attitude-status'].textContent,'수신 중단 4.2s');
 p.state={...p.state,enabled:false};p.paint();
 assert.deepEqual([nodes.status.textContent,nodes.status.dataset.tone,nodes['flow-state'].textContent],['수신 꺼짐','idle','']);
 // Once the map is drawn there is nothing to say about it.
 assert.equal(p.previewStatus('ready'),'');assert.equal(p.previewStatus('loading'),'지도 불러오는 중');
});

test('the dialog keeps its credits: Cesium\'s logo in sight, every other credit behind one quiet 출처',()=>{
 assert.match(dialogFrame,/<div class="tt-credits"><div class="tt-credits__engine" data-tt="engine-credit"><\/div>/);
 assert.match(dialogFrame,/<details class="adt-sources tt-sources"><summary title="[^"]+">출처<\/summary><div class="tt-credits__list"><p class="tt-credits__model" data-tt="credit"><\/p>/);
 assert.match(css,/\.tt-dialog \.tt-credits__engine :is\(\.cesium-credit-textContainer,\.cesium-credit-expand-link\)\{display:none!important\}/,
  'the logo stays where Cesium draws it; its words and its link are listed under 출처');
 // Opening 출처 copies each credit Cesium keeps for the map, on screen or behind its own link; none is dropped.
 const p=new TwinningTestPanel({document:fakeDocument}),list=new FakeElement('ul'),asked=[];
 const credit=text=>({textContent:text,querySelector:()=>null,childNodes:[{cloneNode:()=>text}]});
 const d={querySelector:selector=>(asked.push(selector),list),
  querySelectorAll:selector=>(asked.push(selector),[credit('Earthstar Geographics'),credit(' '),credit('Source: Esri, Maxar')])};
 p.listCredits(d);p.listCredits(d);
 assert.deepEqual(list.children.map(item=>item.textContent),['Earthstar Geographics','Source: Esri, Maxar'],'listed once each, however often it opens');
 assert.match(asked.join(' '),/cesium-credit-textContainer/);assert.match(asked.join(' '),/cesium-credit-lightbox li/);
});

test('the dialog\'s stylesheet keeps to the dialog and takes every colour, size and corner from the tokens',()=>{
 // Every rule is under .tt-dialog: VertiSim's terminal and the 동기화 설정 page use the same short names (.tt-card, .tt-chart).
 const plain=css.replace(/\/\*[\s\S]*?\*\//g,''),selectors=[];let depth=0,head='';
 for(const ch of plain){
  if(ch==='{'){const s=head.trim();if(!s.startsWith('@')&&!/^(from|to|\d+%)$/.test(s))selectors.push(...s.split(/,(?![^()]*\))/).map(x=>x.trim()));depth++;head='';}
  else if(ch==='}'){depth--;head='';}else if(ch===';'&&depth>0)head='';else head+=ch;
 }
 assert.ok(selectors.length>80);
 assert.deepEqual(selectors.filter(s=>!s.startsWith('.tt-dialog')),[]);
 for(const name of ['.tt-dialog .tt-card','.tt-dialog .tt-chart','.tt-dialog .tt-device'])assert.ok(selectors.includes(name),name);
 assert.doesNotMatch(css,/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|var\(--lt-/,'no colour of its own');
 assert.deepEqual([...css.matchAll(/font(?:-size)?:\s*(?:[0-9]+ )?([0-9.]+)px/g)].map(m=>Number(m[1])).filter(px=>px<11),[]);
 assert.deepEqual([...css.matchAll(/border-radius:([^;}]+)/g)].map(m=>m[1]).filter(value=>!/^var\(--adt-radius-(tag|control|panel|pill)\)$|^50%$/.test(value)),[]);
 assert.deepEqual([...new Set([...css.matchAll(/var\((--adt-[a-z0-9-]+)/g)].map(m=>m[1]))].filter(name=>!tokens.includes(`${name}:`)),[]);
 // The attitude ball is an instrument: the flight set in both themes.
 assert.match(css,/\.tt-dialog \.tt-sky\{[^}]*var\(--adt-flight-sky\)/);assert.match(css,/\.tt-dialog \.tt-ground\{[^}]*var\(--adt-flight-earth\)/);
 // Nothing moves unless motion is allowed.
 const moving=css.indexOf('@media(prefers-reduced-motion:no-preference){');
 assert.ok(moving>0);assert.equal(css.slice(0,moving).includes('animation:'),false);
});

const cssRule=selector=>css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\{([^}]*)\\}`))?.[1]??'';

test('the dialog opens with the focus on its name, so no control is ringed until the keyboard moves',()=>{
 // showModal() gives the opening focus to the first control, and Edge rings that select even after a mouse click.
 assert.equal((dialogFrame.match(/\sautofocus[\s>]/g)||[]).length,1,'one place takes the opening focus');
 assert.match(dialogFrame,/<h2 class="tt-title" tabindex="-1" autofocus>/);
 assert.match(cssRule('.tt-dialog .tt-title:focus'),/^outline:none$/,'the name is not a control and draws no ring');
 assert.match(cssRule('.tt-dialog :focus-visible'),/outline:2px solid var\(--adt-color-focus\)/,'every control keeps its ring');
});

test('the line of what went wrong stands under the map\'s tools however many rows they take; a gone sender is not faded',()=>{
 // One column over the top of the map: the tools, then the error line (four senders wrap the tools onto two rows).
 assert.match(dialogFrame,/<div class="tt-overlay"><div class="tt-map-tools">[\s\S]*?<\/div>\s*<p class="tt-error" data-tt="error" role="alert"><\/p><\/div>/);
 assert.match(cssRule('.tt-dialog .tt-overlay'),/position:absolute/);
 assert.doesNotMatch(cssRule('.tt-dialog .tt-error'),/position:absolute|top:/,'placed by the column, not at a fixed height');
 // A faded chip's words go under 4.5:1 over a bright map: the edge says it instead.
 assert.doesNotMatch(cssRule('.tt-dialog .tt-device[data-status=gone]'),/opacity/);
 assert.match(cssRule('.tt-dialog .tt-device[data-status=gone]'),/border-style:dashed/);
});

test('a narrow, low window scrolls the dialog under its bar instead of squeezing the instruments',()=>{
 const narrow=css.slice(css.indexOf('@media(max-width:960px){'),css.indexOf('@media(prefers-reduced-motion'));
 assert.match(narrow,/\.tt-dialog\{[^}]*overflow:auto/);
 assert.match(narrow,/\.tt-dialog\[open\]\{grid-template-rows:auto minmax\(min-content,1fr\) auto\}/,'the map and the instruments keep their height');
 assert.match(narrow,/\.tt-dialog \.tt-head\{position:sticky;top:0;/);
});
