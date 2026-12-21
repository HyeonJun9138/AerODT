// VehicleTwin's synchronisation settings: the Twinning Test receiver in a frame of its own, the
// airframe on an empty ground with each part's reading beside it, and the life of a studio page.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {LinkTestStudio} from '../../../../user_application/web/domains/uam/live_twinning/link_test_studio.js';
import {TwinningTestPanel} from '../../../../user_application/web/domains/uam/live_twinning/twinning_test_panel.js';
import {GROUP_TITLES,SURFACE_NODES,chartExtent,facingOf,layoutOf,partReading,partsOf,receiverStatus,streamRows,systemFacts} from '../../../../user_application/web/domains/uam/live_twinning/link_test_parts.js';
import {levelQuaternion} from '../../../../digital_twin/visualization/web/twinning_aircraft_view.js';
import {rotorObservation} from '../../../../digital_twin/visualization/web/twinning_rig_pose.js';
import {modelToEnuRotation} from '../../../../digital_twin/visualization/web/twinning_map.js';

const read=name=>readFileSync(new URL(`../../../../user_application/web/domains/uam/live_twinning/${name}`,import.meta.url),'utf8');
const page=read('link_test_studio.js'),receiver=read('twinning_test_panel.js'),css=read('link_test_studio.css');
const frame=page.slice(page.indexOf('const FRAME=`'),page.indexOf('`;',page.indexOf('const FRAME=`')));

function studio(options={}){
  const host=new FakeElement('div'),sent=[],styled=[];
  const s=new LinkTestStudio({document:fakeDocument,host,beacon:(url,body)=>sent.push({url,body}),style:async document=>{styled.push(document);},...options});
  let opened=0;
  // The receiver's own open() is the dialog's, tested with it; here it only has to be asked for.
  s.open=async()=>{opened++;s.dialog=new FakeElement('div');host.append(s.dialog);};
  return {s,host,sent,styled,opens:()=>opened};
}
const vehicle=(patch={})=>({groups:{ATTITUDE:{status:'receiving',age_seconds:.02,count:400,hz:49.6},HEARTBEAT:{status:'stale',age_seconds:4.2,count:3,hz:0}},
  rotors:[{id:'FL',rpm:2400,output_us:1900,command_pct:90,voltage_v:48,current_a:32},{id:'FR',rpm:2420,output_us:1920,command_pct:92,voltage_v:48,current_a:0},
    {id:'RL',rpm:null,output_us:1850,command_pct:85,voltage_v:null,current_a:null},{id:'RR',rpm:null,output_us:null,command_pct:null,voltage_v:null,current_a:null}],
  tilt:[{id:'L',deg:45,output_us:1500},{id:'R',deg:null,output_us:null}],
  surfaces:[{id:'aileron_l',deg:10.04,output_us:1751},{id:'aileron_r',deg:-10,output_us:1250},{id:'ruddervator_l',deg:null,output_us:null},{id:'ruddervator_r',deg:0,output_us:1500}],
  air:{airspeed_mps:31.46,climb_mps:-1.5,altitude_m:310.4},power:{battery_v:48.16,battery_a:95,battery_pct:81},
  navigation:{gps_satellites:16},system:{armed:true,vtol_state:3,landed_state:2,load_pct:42},...patch});

test('the page is the same receiver, not a copy of it',()=>{
  assert.ok(LinkTestStudio.prototype instanceof TwinningTestPanel);
  for(const own of ['api','control','poll','pollHistory','renderHistory','paintDevices','showAsset','applyPose','pageHidden','teardown'])
    assert.equal(Object.hasOwn(LinkTestStudio.prototype,own),false,`${own} is the receiver's`);
});

test('the frame names everything the receiver reads and writes',()=>{
  const asked=new Set([...receiver.matchAll(/this\.\$\('([a-z-]+)'\)/g)].map(match=>match[1]));
  // Names the receiver builds from a sensor's name.
  for(const sensor of ['attitude','acceleration','gps'])asked.add(`${sensor}-status`);
  for(const chart of ['attitude','acceleration'])asked.add(`${chart}-chart`);
  const named=new Set([...frame.matchAll(/data-tt="([a-z-]+)"/g)].map(match=>match[1]));
  asked.delete('close');
  assert.deepEqual([...asked].filter(key=>!named.has(key)),[],'nothing the receiver asks for is missing');
  assert.equal(named.has('close'),false,'the way out is the title bar\'s, not a button of the page');
  assert.equal(named.size,[...frame.matchAll(/data-tt="/g)].length,'and no name is used twice');
  assert.doesNotMatch(frame,/<dialog|tt-dialog/);
  // What the page itself looks up is there too.
  const own=new Set([...frame.matchAll(/data-lts="([a-z-]+)"/g)].map(match=>match[1]));
  const wanted=[...page.matchAll(/(?:this\.part|own)\('([a-z-]+)'\)/g)].map(match=>match[1]);
  assert.deepEqual(wanted.filter(key=>!own.has(key)),[]);
});

test('the frame is drawn from the design system and its own stylesheet',()=>{
  const used=new Set([...frame.matchAll(/class="([^"]+)"/g)].flatMap(match=>match[1].split(/\s+/)));
  const own=[...used].filter(name=>name.startsWith('lts-'));
  assert.ok(own.length>20);
  assert.deepEqual(own.filter(name=>!css.includes(`.${name}`)),[],'every class of the page has its rule');
  assert.deepEqual([...used].filter(name=>!/^(lts-|adt-|vs-(select|input|field))/.test(name)),[],'the rest are the design system\'s parts');
  // What the receiver and the page draw themselves is coloured for both grounds.
  for(const drawn of ['.tt-device','.tt-chart-grid','.tt-chart-label','.tt-chart-series-0','.tt-chart-series-1','.tt-chart-series-2'])
    assert.ok(css.includes(`.lts-root ${drawn}`),drawn);
  for(const drawn of ['.lts-callout','.lts-leaders path','.lts-stream'])assert.ok(css.includes(drawn),drawn);
  assert.match(css,/:root\[data-theme="light"\] \.lts-root\{[^}]*--lts-ground:#ffffff/,'white ground on the light theme');
  assert.match(css,/\.lts-root\{[^}]*--lts-ground:#0b0f13/,'near black on the dark');
  const motion=css.indexOf('@media(prefers-reduced-motion:no-preference){');
  assert.ok(motion>0);
  assert.equal(css.slice(0,motion).includes('animation:'),false,'nothing moves unless motion is wanted');
  assert.equal(/transition:top/.test(css.slice(0,motion)),false);
});

test('the receiver\'s chart parts are named so a frame can colour them',()=>{
  const nodes={};const p=new TwinningTestPanel({document:fakeDocument});p.dialog={};p.$=key=>nodes[key]??(nodes[key]=new FakeElement('div'));
  p.history={now_s:100,rows:[{time_s:90,attitude:[1,2,3]},{time_s:91,attitude:[2,3,4]}]};p.renderHistory();
  const paths=nodes['attitude-chart'].querySelectorAll('path');
  assert.deepEqual(paths.filter(n=>n.getAttribute('fill')==='none').map(n=>n.getAttribute('class')),
    ['tt-chart-series tt-chart-series-0','tt-chart-series tt-chart-series-1','tt-chart-series tt-chart-series-2']);
  assert.equal(paths.filter(n=>n.getAttribute('class')==='tt-chart-grid').length,3);
});

test('the page starts with the KP-2A and asks for the transport it is set to',async()=>{
  assert.equal(new LinkTestStudio({document:fakeDocument,host:new FakeElement('div')}).preferredAsset(),'kp2a');
  assert.equal(new TwinningTestPanel({document:fakeDocument}).preferredAsset(),null,'the dialog keeps the first in the list');
  // The receiver sends the transport only when its frame offers the choice.
  const calls=[];
  for(const withTransport of [true,false]){
    const p=new TwinningTestPanel({document:fakeDocument,fetch:async(url,options)=>{calls.push(JSON.parse(options.body));return {ok:true,json:async()=>({enabled:true})};}});
    const nodes={host:{value:'0.0.0.0'},port:{value:'14550'},asset:{value:'kp2a'},...(withTransport?{transport:{value:'mavlink_udp'}}:{})};
    p.dialog={};p.$=key=>nodes[key]??(key==='transport'?null:(nodes[key]=new FakeElement('div')));p.paint=()=>{};p.buttons=()=>{};
    await p.control('start',{host:nodes.host.value,port:Number(nodes.port.value),asset_id:nodes.asset.value,...(p.$('transport')?{transport:p.$('transport').value}:{})});
  }
  assert.equal(calls[0].transport,'mavlink_udp');assert.equal('transport' in calls[1],false);
  assert.match(receiver,/\.\.\.\(this\.\$\('transport'\)\?\{transport:this\.\$\('transport'\)\.value\}:\{\}\)/);
});

test('which parts carry a reading depends on the model and on what the transport reports',()=>{
  assert.deepEqual(partsOf('kp2a','mavlink_udp').map(part=>part.id),['rotor_fl','rotor_rl','aileron_l','ruddervator_l','rotor_fr','rotor_rr','aileron_r','ruddervator_r','imu','gps','air','power']);
  assert.deepEqual(partsOf('kp2a','jsonl_tcp').map(part=>part.id),['imu','gps'],'the JSON sender reports the airframe as a whole');
  assert.deepEqual(partsOf('a320','mavlink_udp').map(part=>part.id),['imu','gps','air','power'],'a model whose parts were not measured');
  assert.ok(partsOf('kp2a','mavlink_udp').every(part=>part.side?part.anchor.length===3:!part.anchor),'a part with a place on the airframe has a point; the rest have none');
  // Left is negative z in the model file; the surfaces map to the nodes on their own side.
  const byId=Object.fromEntries(partsOf('kp2a','mavlink_udp').map(part=>[part.id,part]));
  assert.ok(byId.rotor_fl.anchor[2]<0&&byId.rotor_fr.anchor[2]>0&&byId.aileron_l.anchor[2]<0&&byId.ruddervator_r.anchor[2]>0);
  assert.deepEqual(SURFACE_NODES.kp2a,{aileron_l:'KP2_control_surface_0',aileron_r:'KP2_control_surface_3',ruddervator_l:'KP2_control_surface_2',ruddervator_r:'KP2_control_surface_1'});
});

test('each part says its own figure, and says nothing it was not told',()=>{
  const state={vehicle:vehicle(),sensors:{attitude:{status:'receiving'},gps:{status:'stale'}},attitude:{roll_deg:13.5,pitch_deg:-5.7,yaw_deg:-163.6},
    acceleration:{x_mps2:-.4,y_mps2:.18,z_mps2:-9.57},gps:{latitude_deg:37.543551,longitude_deg:127.077069,altitude_m:124.6}};
  const reading=id=>partReading(partsOf('kp2a','mavlink_udp').find(part=>part.id===id),state);
  assert.deepEqual(reading('rotor_fl'),{figure:'2,400',unit:'rpm',note:'틸트 45°, 출력 90 %, 32.0 A',state:'receiving'});
  assert.deepEqual(reading('rotor_fr'),{figure:'2,420',unit:'rpm',note:'틸트 —°, 출력 92 %',state:'receiving'},'a tilt that was not reported is not a number');
  assert.deepEqual(reading('rotor_rl'),{figure:'—',unit:'rpm',note:'출력 85 %',state:'receiving'},'an output without a speed is not a speed');
  assert.deepEqual(reading('rotor_rr'),{figure:'—',unit:'rpm',note:'출력 — %',state:'idle'});
  assert.deepEqual(reading('aileron_l'),{figure:'+10.0',unit:'°',note:'1751 µs',state:'receiving'});
  assert.deepEqual(reading('ruddervator_l'),{figure:'—',unit:'°',note:'출력 없음',state:'idle'});
  assert.deepEqual(reading('ruddervator_r'),{figure:'0.0',unit:'°',note:'1500 µs',state:'receiving'});
  assert.deepEqual(reading('imu'),{figure:'+14° -6° -164°',unit:'',note:'가속 -0.4 +0.2 -9.6 m/s²',state:'receiving'});
  assert.deepEqual(reading('gps'),{figure:'37.5436, 127.0771',unit:'',note:'고도 124.6 m, 위성 16',state:'stale'});
  assert.deepEqual(reading('air'),{figure:'31.5',unit:'m/s',note:'상승 -1.5 m/s, 고도 310 m',state:'receiving'});
  assert.deepEqual(reading('power'),{figure:'48.2',unit:'V',note:'95.0 A, 81 %',state:'receiving'});
  const silent=partReading(partsOf('kp2a','jsonl_tcp')[0],{sensors:{}});
  assert.deepEqual(silent,{figure:'—',unit:'',note:'가속도 없음',state:'idle'});
});

test('the streams list is the messages being heard, or the three sensors of the JSON sender',()=>{
  assert.deepEqual(streamRows({vehicle:vehicle()}),[{name:'ATTITUDE',status:'receiving',rate:'50 Hz',age:'0.0 s',count:400},
    {name:'HEARTBEAT',status:'stale',rate:'0.0 Hz',age:'4.2 s',count:3}]);
  assert.deepEqual(streamRows({sensors:{attitude:{status:'receiving',age_seconds:.1}}}).map(row=>[row.name,row.status,row.age]),
    [['자세','receiving','0.1 s'],['가속도','waiting','—'],['GPS','waiting','—']]);
  assert.deepEqual(systemFacts({vehicle:vehicle()}),[['시동','걸림'],['비행 형태','회전익'],['착지 상태','비행 중'],['처리 부하','42 %']]);
  assert.deepEqual(systemFacts({vehicle:vehicle({system:{armed:false}})}),[['시동','꺼짐']],'only what was said');
  assert.deepEqual(systemFacts({}),[]);
});

test('the status chip says where the receiver stands in one word, and the charts\' scale is what was received',()=>{
  assert.deepEqual(receiverStatus(null),{text:'확인 중',tone:'idle'});
  assert.deepEqual(receiverStatus({enabled:false}),{text:'수신 꺼짐',tone:'idle'});
  assert.deepEqual(receiverStatus({enabled:true,connected:false}),{text:'연결 대기',tone:'caution'});
  assert.deepEqual(receiverStatus({enabled:true,connected:true,receive_hz:49.6,sensors:{attitude:{status:'receiving'},gps:{status:'waiting'}}}),{text:'수신 중 50 Hz',tone:'ok'});
  assert.deepEqual(receiverStatus({enabled:true,connected:true,receive_hz:.2,sensors:{attitude:{status:'receiving'}}}),{text:'수신 중',tone:'ok'},'never 수신 중 0 Hz');
  assert.deepEqual(receiverStatus({enabled:true,connected:true,sensors:{attitude:{status:'stale'}}}),{text:'수신 중단',tone:'caution'});
  assert.deepEqual(receiverStatus({enabled:true,connected:true,sensors:{attitude:{status:'waiting'}}}),{text:'센서 대기',tone:'caution'});
  assert.equal(chartExtent({rows:[{attitude:[1,-12.5,3]},{attitude:[2,2,null]},{acceleration:[0,0,9.8]}]},'attitude'),12.5);
  assert.equal(chartExtent({rows:[{attitude:[.1,.2,.3]}]},'attitude'),1,'never under one');
  assert.equal(chartExtent({rows:[]},'attitude'),null);assert.equal(chartExtent(null,'attitude'),null);
});

test('the readings are set out by side and group, and what belongs to the whole airframe in a row',()=>{
  const layout=layoutOf(partsOf('kp2a','mavlink_udp'));
  assert.deepEqual(layout.left.map(group=>[group.title,group.parts.map(part=>part.id)]),[['추진',['rotor_fl','rotor_rl']],['조종면',['aileron_l','ruddervator_l']]]);
  assert.deepEqual(layout.right.map(group=>[group.title,group.parts.map(part=>part.id)]),[['추진',['rotor_fr','rotor_rr']],['조종면',['aileron_r','ruddervator_r']]]);
  assert.deepEqual(layout.whole.map(part=>part.id),['imu','gps','air','power']);
  assert.equal(GROUP_TITLES.airframe,'기체');
  // The JSON sender, and a model whose parts were not measured, have only the row.
  const whole=layoutOf(partsOf('kp2a','jsonl_tcp'));
  assert.deepEqual([whole.left,whole.right,whole.whole.map(part=>part.id)],[[],[],['imu','gps']]);
  assert.deepEqual(layoutOf(partsOf('a320','mavlink_udp')).left,[]);
});

test('the columns stand on the side the airframe shows them, and change sides only when it has turned round',()=>{
  const parts=partsOf('kp2a','mavlink_udp').filter(part=>part.side);
  const seen=(leftX,rightX)=>parts.map(part=>({id:part.id,x:part.side==='left'?leftX:rightX,y:100}));
  assert.equal(facingOf(seen(400,800),parts),'behind');
  assert.equal(facingOf(seen(800,400),parts),'ahead');
  assert.equal(facingOf(seen(610,600),parts,'behind'),'behind','end on, it stays as it was');
  assert.equal(facingOf(seen(610,600),parts,'ahead'),'ahead');
  assert.equal(facingOf([],parts,'ahead'),'ahead','nothing drawn yet changes nothing');
  assert.equal(facingOf(seen(400,800).filter(point=>point.id.endsWith('_l')),parts,'behind'),'behind');
});

test('each shaft is asked to turn at its own speed and stand at its own hinge angle',()=>{
  const asked=rotorObservation(vehicle());
  assert.equal(asked.measured.airframe,'vtol-front-tiltrotor');
  assert.deepEqual(asked.measured.rotors.map(rotor=>rotor.id),['Prop_FL_actuator','Prop_FR_actuator','Prop_RL_actuator','Prop_RR_actuator']);
  const [fl,fr,rl,rr]=asked.measured.rotors;
  assert.ok(Math.abs(fl.speed_radps-2400*Math.PI/30)<1e-9&&Math.abs(fl.tilt_actual_rad-Math.PI/4)<1e-9);
  assert.equal(fr.tilt_actual_rad,0,'a hinge that reported nothing stands as authored, rotors up');
  assert.deepEqual([rl.speed_radps,rl.tilt_actual_rad,rr.speed_radps],[0,0,0],'a shaft with no reported speed is not spun from the others');
  assert.deepEqual(rotorObservation(null).measured.rotors.map(rotor=>rotor.speed_radps),[0,0,0,0]);
});

test('on the empty ground the airframe keeps its nose ahead: roll and pitch, no heading',()=>{
  assert.deepEqual(levelQuaternion([0,0,137]),[1,0,0,0],'the heading alone turns nothing');
  assert.deepEqual(levelQuaternion(null),[1,0,0,0]);assert.deepEqual(levelQuaternion([NaN,0,0]),[1,0,0,0]);
  // Rolled right 30 degrees: the nose stays north, and the left wing (model +Y) rises.
  const rolled=modelToEnuRotation(levelQuaternion([30,0,-90]));
  assert.ok(Math.abs(rolled[0])<1e-9&&Math.abs(rolled[1]-1)<1e-9&&Math.abs(rolled[2])<1e-9,'nose north');
  assert.ok(rolled[5]>.49&&rolled[5]<.51,'left wing up by sin 30');
  // Pitched up 20 degrees: the nose rises by sin 20.
  const pitched=modelToEnuRotation(levelQuaternion([0,20,45]));
  assert.ok(Math.abs(pitched[2]-Math.sin(20*Math.PI/180))<1e-9&&Math.abs(pitched[0])<1e-9);
});

test('starting waits for the stylesheet, then opens into the page it was given',async()=>{
  const {s,host,styled,opens}=studio();
  assert.equal(await s.start(),s);
  assert.deepEqual(styled,[fakeDocument]);assert.equal(opens(),1);
  assert.deepEqual(host.children,[s.dialog],'in the studio page, not on the document');
  let grounds=0;s.preview={setBackground(){grounds++;},close(){}};
  s.activate();
  assert.equal(opens(),1,'a page that is already up is left as it is');
  assert.equal(grounds,1,'but its ground follows a change of theme');
});

test('leaving takes the page down and leaves the receiver as it is; coming back builds it again',async()=>{
  const {s,host,sent,opens}=studio();
  await s.start();
  let closed=0;s.preview={close(){closed++;}};s.timer=setTimeout(()=>assert.fail('polling went on'),5);
  s.state={enabled:true};s.operationId='op-1';
  s.deactivate();
  assert.equal(sent.length,0,'the monitoring page watches the same receiver');
  assert.equal(host.children.length,0);assert.equal(s.dialog,null);assert.equal(closed,1);assert.equal(s.preview,null);
  assert.equal(s.state,null);assert.equal(s.operationId,null);
  await new Promise(resolve=>setTimeout(resolve,15));
  s.deactivate();
  assert.equal(sent.length,0);
  s.activate();
  assert.equal(opens(),2);assert.equal(host.children.length,1);
});

test('when the browser page goes, a receiver this page left running is stopped, once',async()=>{
  const up=studio();
  await up.s.start();up.s.state={enabled:true};up.s.operationId='op-1';
  up.s.destroy();
  assert.equal(up.sent.length,1);assert.equal(up.sent[0].url,'/api/twinning-test/stop');
  assert.equal(JSON.parse(await up.sent[0].body.text()).operation_id,'op-1');
  assert.equal(up.host.children.length,0,'and the page is taken down with it');
  up.s.destroy();
  assert.equal(up.sent.length,1);
  // Left for the mode cards first: what it started is remembered until the page closes.
  const left=studio();
  await left.s.start();left.s.busy=true;left.s.state={enabled:false};left.s.operationId='starting';
  left.s.deactivate();
  assert.equal(left.sent.length,0);
  left.s.destroy();
  assert.equal(JSON.parse(await left.sent[0].body.text()).operation_id,'starting','a start that had not answered yet is cancelled by its id');
  // Stopped by its own button before leaving, or never started: nothing to stop.
  const idle=studio();
  await idle.s.start();idle.s.state={enabled:false};idle.s.deactivate();idle.s.destroy();
  assert.equal(idle.sent.length,0);
  // Came back and stopped it there: the earlier start is not held against it.
  const back=studio();
  await back.s.start();back.s.state={enabled:true};back.s.deactivate();
  back.s.activate();back.s.state={enabled:false};back.s.destroy();
  assert.equal(back.sent.length,0);
});

test('the view the receiver is given is the airframe alone, and it says its state in its own words',async()=>{
  const s=new LinkTestStudio({document:fakeDocument,host:new FakeElement('div'),loadAircraft:async()=>({TwinningAircraftView:'aircraft'})});
  assert.equal(s.previewStatus('ready'),'','once drawn the corner is left to the readings');
  assert.equal(s.previewStatus('loading'),'기체 불러오는 중');
  assert.equal((await s.loadPreview()).TwinningPreview,'aircraft');
  // The map is the monitoring page's: this one offers no way to it and keeps no rule for it.
  assert.doesNotMatch(page,/loadMap|showStage|twinning_map\.js|지도에서/);
  assert.doesNotMatch(css,/data-stage|lts-credit|lts-stage__head/);
  assert.match(frame,/aria-label="비행체와 파츠별 수신값"/);
  assert.equal(new LinkTestStudio({document:fakeDocument,host:new FakeElement('div')}).frame().getAttribute('aria-label'),'동기화 설정');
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
function framed({studioFrame=true,state={}}={}){
  const events=[];
  const document={...fakeDocument,dispatchEvent:event=>events.push(event),
    createElement:tag=>{
      const node=new FakeElement(tag);
      Object.defineProperty(node,'innerHTML',{set(html){node.replaceChildren();parseInto(document,node,html);}});
      Object.defineProperty(node,'firstElementChild',{get(){return node.children[0]??null;}});
      node.listeners={};node.addEventListener=(type,listener)=>{node.listeners[type]=listener;};node.removeEventListener=()=>{};
      return node;
    },
    createElementNS:(_space,tag)=>document.createElement(tag)};
  const host=document.createElement('div'),views=document.createElement('div'),tools=document.createElement('div');
  let scenes=0;
  if(studioFrame)host.studioFrame={views,tools,key:'link_test',scene:()=>{scenes++;}};
  const answers={'/api/visual-assets':{assets:[{asset_id:'kp2a',kind:'aircraft',uri:'/visual-assets/kp2a.glb',title:'KP-2A',attribution:'KP-2A · AMVLab'}]},
    '/api/twinning-test':{enabled:false,connected:false,host:'0.0.0.0',port:5005,transport:'jsonl_tcp',session_id:1,count:0,sensors:{},devices:[],...state},
    '/api/twinning-test/history':{session_id:1,now_s:0,rows:[]}};
  const fetch=async url=>({ok:true,json:async()=>answers[url]});
  const s=new LinkTestStudio({document,window:{},host,fetch,style:async()=>{}});
  return {s,host,views,tools,events,scenes:()=>scenes,settle:()=>new Promise(resolve=>setTimeout(resolve,5))};
}

test('in the studio frame the airframe fills the page: the bar holds the airframe, the mode, the status and the action; the panels float and shut',async()=>{
  const {s,views,tools,events,scenes,settle}=framed();
  await s.start();await settle();
  try{
  assert.equal(scenes(),1,'the page asks for the whole place under the bar');
  assert.equal(s.dialog.querySelector('.lts-bar'),null,'no second bar inside the page');
  // Beside the title: which airframe is linked. At the end: the panels' buttons, then the status, 시험 모드 and the action it arms.
  assert.deepEqual(views.children.map(node=>node.className),['lts-bar__views']);
  assert.equal(views.querySelector('.lts-asset'),s.$('asset'));assert.equal(s.$('asset').value,'kp2a');
  assert.deepEqual(tools.querySelectorAll('.adt-float-toggle').map(node=>node.title),['연결','계기','수신 항목','최근 60초']);
  const end=tools.querySelector('.lts-bar__end');
  for(const key of ['mode','status','start','stop'])assert.ok(end.querySelectorAll(`[data-tt=${key}]`).length===1,key);
  assert.deepEqual(end.children.map(node=>node.getAttribute('data-tt')??node.children.find(child=>child.getAttribute('data-tt'))?.getAttribute('data-tt')),
    ['status','mode','start','stop'],'the switch stands next to the action it arms');
  assert.equal(s.$('status').textContent,'수신 꺼짐');assert.equal(s.$('status').dataset.tone,'idle');
  // A button that cannot be pressed says why on hover.
  assert.deepEqual([s.$('start').disabled,s.$('start').title],[true,'시험 모드 켜기 필요']);
  assert.deepEqual([s.$('calibrate').disabled,s.$('calibrate').title],[true,'자세 수신 중에만 설정']);
  // Which MAVLink output moves which part is a disclosure of its own, shut, and only for MAVLink.
  const channels=s.part('channels');
  assert.equal(channels.tagName,'DETAILS');assert.equal(channels.getAttribute('open'),null);assert.equal(channels.hidden,true);
  assert.deepEqual([s.$('start').hidden,s.$('stop').hidden],[false,true],'one action at a time');
  // Only the link is open at first; the rest is a button away, and shuts again.
  assert.deepEqual(['link','instruments','received','history'].map(id=>s.panels.isOpen(id)),[true,false,false,false]);
  const toggle=tools.querySelectorAll('.adt-float-toggle')[1];
  toggle.click();assert.equal(s.panels.isOpen('instruments'),true);
  toggle.click();assert.equal(s.panels.isOpen('instruments'),false);
  // No panel repeats its name inside, and nothing is behind tabs any more.
  assert.equal(s.dialog.querySelectorAll('.adt-seg').length,0);
  // The credits are handed to the studio's 출처, not drawn on the ground.
  assert.equal(s.dialog.querySelector('[data-tt=engine-credit]'),null);
  const credits=events.findLast(event=>event.type==='aerodt-credits').detail;
  assert.deepEqual([credits.owner,credits.shown,credits.ion],['link_test',true,false]);
  assert.ok(credits.nodes[0].querySelector('[data-tt=engine-credit]'));
  assert.equal(credits.nodes[0].querySelector('[data-tt=credit]'),s.$('credit'),'the model\'s own credit is written there too');
  // Without the 3D engine the ground's corner says so in a word.
  assert.equal(s.$('model-status').textContent,'지도 엔진 없음');
  }catch(error){s.destroy();throw error;}
  s.destroy();
  assert.deepEqual([views.children.length,tools.children.length],[0,0],'leaving takes its parts out of the bar');
  assert.equal(events.at(-1).detail.shown,false);
});

test('the row under the airframe gives up what the open instruments panel shows in full',async()=>{
  const {s,tools,settle}=framed({state:{enabled:true,connected:true,sensors:{attitude:{status:'receiving'},gps:{status:'receiving'}},
    attitude:{roll_deg:1,pitch_deg:2,yaw_deg:3},gps:{latitude_deg:37.5,longitude_deg:127,altitude_m:40},asset_id:'kp2a'}});
  await s.start();await settle();
  try{
    assert.deepEqual([...s.labels.keys()],['imu','gps'],'with the instruments shut, the JSON sender\'s attitude and position stand under the airframe');
    tools.querySelectorAll('.adt-float-toggle')[1].click();s.paint();
    assert.deepEqual([...s.labels.keys()],[]);
    tools.querySelectorAll('.adt-float-toggle')[1].click();s.paint();
    assert.deepEqual([...s.labels.keys()],['imu','gps']);
    assert.deepEqual([s.$('start').hidden,s.$('stop').hidden],[true,false]);
  }finally{s.destroy();}
});

test('what an action met is said once, at the top of the ground; a receiver that does not answer is said once, by the chip',async()=>{
  const {s,settle}=framed();
  await s.start();await settle();
  try{
    // A refused start: the line says why; the chip still says where the receiver stands, in its own tone.
    s.say(new Error('already_listening'));
    assert.equal(s.$('error').textContent,'이미 수신 중');assert.equal(s.$('error').title,'already_listening');
    assert.deepEqual([s.$('status').textContent,s.$('status').dataset.tone],['수신 꺼짐','idle'],'the chip\'s colour never says more than its word');
    // The receiver stops answering: the chip says the link failed, the reason on hover, and the line is not a second copy.
    s.say(new TypeError('Failed to fetch'),{until:'answer'});
    assert.deepEqual([s.$('status').textContent,s.$('status').dataset.tone,s.$('status').title],['연결 실패','danger','수신부 응답 없음']);
    assert.equal(s.$('error').textContent,'');
    // It answers again: the chip is the receiver's once more.
    s.say(null);s.paint();
    assert.deepEqual([s.$('error').textContent,s.$('status').textContent,s.$('status').dataset.tone,s.$('status').title],['','수신 꺼짐','idle','']);
  }finally{s.destroy();}
});

test('without the studio the same parts stand in a bar of the page\'s own',async()=>{
  const {s,settle}=framed({studioFrame:false});
  await s.start();await settle();
  try{
    const bar=s.dialog.children[0];
    assert.equal(bar.className,'lts-bar');
    assert.ok(bar.querySelector('.lts-asset')&&bar.querySelector('.adt-float-toggles')&&bar.querySelector('.lts-bar__end'));
  }finally{s.destroy();}
});
