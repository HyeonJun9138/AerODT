// OperationalTwin's link and twinning page: what it works out from the Twin's report,
// and what it asks of the Twin when the operator connects.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {DEFAULT_PORT,FLOWS,LINK_TONES,SENDER_KIT,aircraftRows,currentState,linkLine,linkState,operationsReported,packetRate,sensorName,sourceParts,sourceUrl,
  twinningStages} from '../../../solutions/aam/integrated_operations/ui/operational_twin/link_model.js';
import {OperationalTwinStudio} from '../../../solutions/aam/integrated_operations/ui/operational_twin/operational_twin_studio.js';

const folder=new URL('../../../solutions/aam/integrated_operations/ui/operational_twin/',import.meta.url);
const aircraft=(name,patch={})=>({entity_id:`physical:${name}`,name,process_id:'run-1',route:{origin:'A',destination:'B'},phase:'cruise',
  measurement_age_s:.1,packet_age_s:.1,sequence:9,estimation:{mode:'filtered',horizontal_sigma_m:.34},...patch});
const report=(patch={})=>({enabled:true,receiving:true,simulation_suspended:false,status:'ready',message:'Physical 센서 수신',source_url:'http://192.168.0.12:8770',
  aircraft:[aircraft('UAM2'),aircraft('UAM1',{measurement_age_s:3.2})],telemetry_shards:1,
  counters:{accepted:1200,missing_packets:2,duplicates:1,rejected:0,coalesced_packets:0,late_sensors:4},
  alignment:{aircraft:2,modes:{filtered:1,coasting:1},gnss_outliers:1,attitude_outliers:0,max_horizontal_sigma_m:1.25},
  clock:{offset_s:-.0124,uncertainty_s:.003,sampled_at:100,corrections:2},operations:null,...patch});

test('an address on this PC, a private network or a VPN becomes the one spelling the server takes',()=>{
  assert.equal(DEFAULT_PORT,8770);
  for(const [host,port,url] of [['127.0.0.1',18770,'http://127.0.0.1:18770'],[' 10.0.0.5 ','8770','http://10.0.0.5:8770'],['172.16.4.9',8770,'http://172.16.4.9:8770'],
    ['172.31.255.1',65535,'http://172.31.255.1:65535'],['192.168.0.12',8770,'http://192.168.0.12:8770'],['100.64.3.2',1024,'http://100.64.3.2:1024']])
    assert.deepEqual(sourceUrl(host,port),{url});
  assert.deepEqual(sourceParts('http://192.168.0.12:8770'),{host:'192.168.0.12',port:8770});
  assert.equal(sourceParts(''),null);assert.equal(sourceParts('http://name:8770'),null);
});

test('a name, a public host, a metadata address or a port out of range is refused with the reason',()=>{
  for(const host of ['remote.example','8.8.8.8','169.254.169.254','172.32.0.1','0.0.0.0','224.0.0.1','192.168.0.300','192.168.0','','http://192.168.0.12'])
    assert.ok(sourceUrl(host,8770).error,host);
  for(const port of [80,70000,'','8770.5','abc'])assert.match(sourceUrl('192.168.0.12',port).error,/포트/);
  assert.match(sourceUrl('8.8.8.8',8770).error,/내부망/);assert.match(sourceUrl('server',8770).error,/IPv4/);
});

test('where the link stands is one word',()=>{
  assert.deepEqual(linkState(null),{level:'unknown',label:'확인 중'});
  assert.equal(linkState(report({source_url:''})).level,'off');
  assert.equal(linkState(report({enabled:false})).label,'수신 꺼짐');
  assert.equal(linkState(report({simulation_suspended:true})).level,'paused');
  assert.deepEqual(linkState(report()),{level:'receiving',label:'수신 중'});
  assert.equal(linkState(report({status:'stale'})).level,'stale');
  assert.equal(linkState(report({status:'error'})).label,'연결 실패');
  assert.equal(linkState(report({status:'connecting'})).level,'connecting');
});

test('the source\'s status is one short line; the server\'s own words, an exception\'s name among them, are its detail',()=>{
  const failing=report({status:'error',message:'Physical 연결 실패 (ConnectError), 자동 재연결 중'});
  assert.deepEqual(linkLine(failing),{text:'연결 실패, 재연결 중',detail:'Physical 연결 실패 (ConnectError), 자동 재연결 중'});
  assert.deepEqual(linkLine(report()),{text:'수신 중',detail:'Physical 센서 수신'});
  assert.deepEqual(linkLine(report({simulation_suspended:true})),{text:'수신 일시정지',detail:'시뮬레이션 실행 중'});
  assert.equal(linkLine(report({source_url:''})).text,'연결 필요');assert.equal(linkLine(null).text,'확인 중');
  assert.deepEqual(Object.keys(LINK_TONES).sort(),['connecting','error','off','paused','receiving','stale','unknown']);
  assert.deepEqual([LINK_TONES.receiving,LINK_TONES.stale,LINK_TONES.error,LINK_TONES.off],['ok','caution','danger','idle'],'amber only for caution, red only for danger');
});

test('the Twinning Module is six steps, each with the figure that says how it is doing',()=>{
  const stages=twinningStages(report(),59.96);
  assert.deepEqual(stages.map(stage=>stage.title),['P2D 인터페이스','식별 확인','공간 정렬','시간 정렬','상태 추정','유효성 갱신']);
  assert.deepEqual(stages.map(stage=>stage.value),['60.0 패킷/초','거부 0, 중복 1','이상치 1','-12 ms','2대','유효 1, 지연 1']);
  assert.equal(stages[0].note,'수락 1,200, 누락 2');assert.equal(stages[1].note,'출처 1곳');
  assert.equal(stages[2].note,'GNSS 1, 자세 0, 늦은 센서 4');assert.equal(stages[3].note,'± 3 ms, 보정 2회');
  assert.equal(stages[4].note,'보정 중 1, 관측 사이 예측 1');assert.equal(stages[5].note,'최대 수평 σ 1.3 m');
  assert.deepEqual(stages.map(stage=>stage.level),['ok','ok','caution','ok','ok','caution']);
  assert.equal(twinningStages(report())[0].value,'수락 1,200','before a rate is known');
  assert.equal(twinningStages(report({clock:{offset_s:-.0002,uncertainty_s:.0004,sampled_at:5,corrections:0}}))[3].value,'0 ms','never "-0"');
  assert.equal(twinningStages(report({clock:{offset_s:.02,uncertainty_s:0,sampled_at:5,corrections:0}}))[3].value,'+20 ms');
  const idle=twinningStages(report({source_url:'',aircraft:[],alignment:{},clock:{},counters:{}}));
  assert.ok(idle.every(stage=>stage.level==='idle'));assert.equal(idle[0].value,'대기');assert.equal(idle[3].value,'측정 전');
  assert.equal(twinningStages(null).length,6);
});

test('the current state lists only what is actually received',()=>{
  assert.deepEqual(currentState(report()).map(tile=>[tile.title,tile.value]),[['기체 상태','2'],['비행 계획','2']]);
  const waiting=report({operations:{source:'physical',event_count:0,history_complete:false}});
  assert.equal(operationsReported(waiting),false,'a source that has sent no reports is not reporting');
  assert.equal(currentState(waiting).length,2);
  const reporting=report({operations:{source:'physical',event_count:1432,history_complete:true}});
  assert.equal(operationsReported(reporting),true);
  assert.deepEqual(currentState(reporting).at(-1),{id:'reports',title:'보고 기록',value:'1,432',unit:'건'});
  assert.equal(operationsReported(report({operations:{source:'scenario',event_count:9,history_complete:true}})),false,'the simulation\'s own records are not the source\'s');
  assert.deepEqual(currentState(null).map(tile=>tile.value),['0','0']);
});

test('aircraft are listed by name with how fresh and how sure each state is',()=>{
  const rows=aircraftRows(report({aircraft:[aircraft('UAM2'),aircraft('UAM1',{measurement_age_s:3.2,route:null,estimation:null})]}));
  assert.deepEqual(rows,[
    {id:'physical:UAM1',name:'UAM1',route:'—',phase:'cruise',age:'3.2 s',fresh:false,mode:'—',sigma:'—'},
    {id:'physical:UAM2',name:'UAM2',route:'A → B',phase:'cruise',age:'0.1 s',fresh:true,mode:'보정 중',sigma:'0.3 m'}]);
  assert.deepEqual(aircraftRows(null),[]);
  // A packet's sensors are named as the sensor arrow lists them: acronyms stay, the rest in Korean.
  assert.deepEqual(['gnss','ahrs','barometer','vehicle','lidar'].map(sensorName),['GNSS','AHRS','기압','기체 보고','LIDAR']);
});

test('the rate is what was accepted between two readings, or unknown',()=>{
  assert.equal(packetRate(report({counters:{accepted:100}}),report({counters:{accepted:160}}),1),60);
  assert.equal(packetRate(report({counters:{accepted:100}}),report({counters:{accepted:40}}),1),null,'a count that started over');
  assert.equal(packetRate(null,report(),1),null);assert.equal(packetRate(report(),report(),0),null);
});

test('every arrow of the picture names its request, and the sender kit is really there',()=>{
  assert.deepEqual(FLOWS.map(flow=>[flow.id,flow.title,flow.request,flow.required]),[['sensor','센서 자료','GET /api/v1/telemetry',true],
    ['reports','보고','GET /api/v1/operations',false],['plans','계획','GET /api/v1/operations',false]]);
  for(const item of SENDER_KIT)assert.ok(existsSync(new URL(`sender_kit/${item.file}`,folder)),item.file);
  const spec=readFileSync(new URL('sender_kit/p2d_sender_api_v1.md',folder),'utf8');
  for(const flow of FLOWS)assert.ok(spec.includes(flow.request.replace('GET ','GET `').replace(/$/,'`'))||spec.includes(flow.request),flow.request);
  assert.match(spec,/aerodt\.uam\.sensor_packet/);assert.match(spec,/reference_sender\.py/);
});

// ---- the page
function studio({answers={}}={}){
  const host=new FakeElement('div'),asked=[],timers=[];let clock=0;
  const fetch=async(path,options={})=>{
    asked.push({path,method:options.method??'GET',body:options.body?JSON.parse(options.body):undefined});
    const answer=answers[`${options.method??'GET'} ${path}`]??answers[path];
    const value=await (typeof answer==='function'?answer(asked.at(-1)):answer);
    if(value instanceof Error)throw value;
    // `http` is the answer's status code; everything else is its body (a report has a `status` of its own).
    const {http=200,...body}=value??{};
    return {ok:http<400,status:http,json:async()=>body};
  };
  const s=new OperationalTwinStudio({document:fakeDocument,host,fetch,style:async()=>{},now:()=>clock,
    setTimer:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;},clearTimer:timer=>{const at=timers.indexOf(timer);if(at>=0)timers.splice(at,1);}});
  const run=async()=>{const timer=timers.shift();clock+=timer.ms;await timer.fn();await new Promise(resolve=>setImmediate(resolve));return timer;};
  return {s,host,asked,timers,run,advance:ms=>{clock+=ms;}};
}
const texts=node=>[...node.walk()].filter(n=>!n.children.length&&n.textContent).map(n=>n.textContent);

test('the page reads the Twin once a second while it is up, and stops when it is left',async()=>{
  const {s,host,asked,timers,run}=studio({answers:{'/api/live/uam':report()}});
  assert.equal(await s.start(),s);
  assert.equal(host.children.length,1);assert.equal(timers.length,1);assert.equal(timers[0].ms,0);
  await run();
  assert.deepEqual(asked.map(a=>a.path),['/api/live/uam']);
  assert.equal(s.root.dataset.link,'receiving');assert.equal(s.live.linkLabel.textContent,'수신 중');assert.equal(s.live.linkAddress.textContent,'192.168.0.12:8770');
  assert.equal(timers[0].ms,1000);
  s.deactivate();
  assert.equal(timers.length,0);
  s.activate();assert.equal(timers.length,1,'coming back reads again');
  s.destroy();assert.equal(host.children.length,0);assert.equal(timers.length,0);
});

test('the picture is the source, what it sends, and the three blocks of the Twin',async()=>{
  const {s,run}=studio({answers:{'/api/live/uam':report()}});
  await s.start();await run();await run();
  const board=s.board;
  assert.deepEqual([...board.walk()].filter(n=>n.tagName==='H3').map(n=>n.textContent),['운용 현장','디지털 트윈']);
  assert.deepEqual(board.querySelectorAll('.ot-node').map(n=>n.dataset.node),['source','p2d','twinning','state']);
  assert.deepEqual(board.querySelectorAll('.ot-flow').map(n=>[n.dataset.node,n.dataset.state]),[['sensor','flowing'],['reports','idle'],['plans','idle']]);
  assert.equal(s.live.sourceSub.textContent,'192.168.0.12:8770');assert.equal(s.live.reportsSub.textContent,'선택');
  assert.equal(s.live.twinningSub.textContent,'추정 2대');assert.equal(s.live.stateSub.textContent,'기체 2대');
  // Each block says what it is beside the picture.
  s.select('sensor');
  assert.ok(texts(s.inspector).includes('GET /api/v1/telemetry'));
  assert.deepEqual(s.inspector.querySelectorAll('a').map(a=>a.getAttribute('download')),['p2d_sender_api_v1.md','sensor_packet_example_v1.json','reference_sender.py']);
  s.select('p2d');assert.ok(texts(s.inspector).includes('1,200'),'counts are written as everywhere else on the page');
  assert.equal(s.live.p2dClock.textContent,'시간 정렬 -12 ms, ± 3 ms, 보정 2회');
  s.select('twinning');assert.equal(s.live.twinningList.children.length,6);
  s.select('state');assert.ok(texts(s.inspector).includes('기체 상태'));assert.ok(texts(s.inspector).includes('2대'),'a count and its counter word stand together');
  s.destroy();
  // Before the clock difference is measured, the line says so once.
  const early=studio({answers:{'/api/live/uam':report({clock:{}})}});
  await early.s.start();await early.run();early.s.select('p2d');
  assert.equal(early.s.live.p2dClock.textContent,'시간 정렬 측정 전');
  early.s.destroy();
});

test('in the studio frame the picture fills the page: the bar holds the views and where the link stands, the detail floats at its right',async()=>{
  const {s,host,run}=studio({answers:{'/api/live/uam':report({status:'error',message:'Physical 연결 실패 (ConnectError), 자동 재연결 중'})}});
  // The studio shell's frame (shell/studio_shell.js): two slots in its one bar, and scene().
  const views=new FakeElement('div'),tools=new FakeElement('div');let scene=0;
  host.studioFrame={views,tools,key:'operational_twin',scene:()=>{scene++;}};
  await s.start();await run();
  assert.equal(scene,1,'the page asks for the whole place under the bar');
  assert.equal(s.root.querySelector('.ot-bar'),null,'no second bar inside the page');
  assert.deepEqual(views.children.map(node=>node.className),['adt-seg ot-views']);
  assert.deepEqual(views.children[0].children.map(button=>[button.textContent,button.getAttribute('aria-pressed')]),[['연결','true'],['트위닝','false']]);
  const chip=tools.querySelector('.ot-link');
  assert.deepEqual([chip.dataset.tone,s.live.linkLabel.textContent,s.live.linkAddress.textContent],['danger','연결 실패','192.168.0.12:8770']);
  assert.match(chip.getAttribute('title'),/ConnectError/,'why, in the server\'s words, is the chip\'s tooltip');
  // The source's settings float at the right under the block's name; their status is one short line.
  assert.equal(s.panels.isOpen('detail'),true);assert.equal(s.detailTitle.textContent,'운용 감시 서버');
  assert.equal(s.live.sourceState.textContent,'연결 실패, 재연결 중');assert.match(s.live.sourceState.getAttribute('title'),/ConnectError/);
  assert.equal(texts(s.inspector).includes('운용 감시 서버'),false,'the name is the panel\'s title, not said again inside');
  assert.deepEqual(s.inspector.querySelectorAll('.ot-tag').map(tag=>tag.textContent),['MD','JSON','PY']);
  // A block pressed on the picture becomes the panel's subject, and a panel put away comes back for it.
  const toggle=tools.querySelector('.adt-float-toggle');
  assert.equal(toggle.title,'상세');toggle.click();assert.equal(s.panels.isOpen('detail'),false);
  s.board.querySelectorAll('.ot-node')[1].click();
  assert.equal(s.panels.isOpen('detail'),true);assert.equal(s.detailTitle.textContent,'P2D 인터페이스');
  s.board.querySelectorAll('.ot-flow')[0].click();
  assert.equal(s.detailTitle.textContent,'센서 자료');assert.equal(s.detailPanel.meta.textContent,'필수');
  // The detail belongs to the picture: on the twinning view its button leaves the bar.
  views.children[0].children[1].click();
  assert.equal(s.view,'twinning');assert.equal(s.panels.group.hidden,true);assert.equal(s.divider.hidden,true);
  chip.click();assert.equal(s.view,'link','the chip opens the source\'s settings');assert.equal(s.detailTitle.textContent,'운용 감시 서버');
  s.destroy();
  assert.deepEqual([views.children.length,tools.children.length],[0,0]);
});

test('an address that cannot be used is said so and nothing is asked',async()=>{
  const {s,asked,run}=studio({answers:{'/api/live/uam':report({source_url:'',status:'unavailable',aircraft:[]})}});
  await s.start();await run();
  assert.equal(s.live.sourceSub.textContent,'주소 없음');assert.equal(s.disconnectButton.hidden,true);
  s.hostInput.value='8.8.8.8';
  await s.connect();
  assert.match(s.live.sourceNotice.textContent,/내부망/);assert.equal(asked.length,1,'only the reading');
  s.destroy();
});

test('connecting sets the source, switches reception on if it was off, and goes to the twinning once it arrives',async()=>{
  let current=report({source_url:'',status:'unavailable',enabled:false,aircraft:[]});
  const {s,asked,run}=studio({answers:{'/api/live/uam':()=>current,
    'PUT /api/live/uam/source':request=>(current=report({source_url:request.body.source_url,status:'connecting',enabled:false,aircraft:[]})),
    'PUT /api/library/sources':()=>{current={...current,enabled:true};return {};}}});
  await s.start();await run();
  s.hostInput.value='192.168.0.12';s.portInput.value='8770';
  await s.connect();
  assert.deepEqual(asked.slice(1).map(a=>[a.method,a.path,a.body]),[['PUT','/api/live/uam/source',{source_url:'http://192.168.0.12:8770'}],
    ['PUT','/api/library/sources',{sources:{uam:{enabled:true}}}]]);
  assert.equal(s.view,'link','not yet: nothing has arrived');
  await run();
  assert.equal(s.view,'link');assert.equal(s.root.dataset.link,'connecting');
  current=report();
  await run();
  assert.equal(s.view,'twinning','the first reading that is receiving');
  assert.equal(s.stageList.children.length,6);assert.equal(s.fleetBody.children.length,2);assert.equal(s.twinningEmpty.hidden,true);
  s.show('link');current=report({status:'stale'});await run();
  assert.equal(s.view,'link','it is taken there once, not every time');
  s.destroy();
});

test('a refusal is shown in the server\'s words, and one from another PC says where to do it',async()=>{
  const {s,run}=studio({answers:{'/api/live/uam':report({source_url:''}),'PUT /api/live/uam/source':{http:403,error:'local_only'}}});
  await s.start();await run();
  s.hostInput.value='192.168.0.12';
  await s.connect();
  assert.equal(s.live.sourceNotice.textContent,'이 PC의 화면에서만 변경 가능');assert.equal(s.followLink,false);
  const refused=studio({answers:{'/api/live/uam':report({source_url:''}),'PUT /api/live/uam/source':{http:422,error:'invalid',message:'IPv4 주소를 확인해 주세요.'}}});
  await refused.s.start();await refused.run();
  refused.s.hostInput.value='192.168.0.12';await refused.s.connect();
  assert.equal(refused.s.live.sourceNotice.textContent,'IPv4 주소를 확인해 주세요.');
  s.destroy();refused.s.destroy();
});

test('taking the source away leaves the twinning view saying there is nothing linked',async()=>{
  let current=report();
  const {s,asked,run}=studio({answers:{'/api/live/uam':()=>current,'DELETE /api/live/uam/source':()=>(current=report({source_url:'',status:'unavailable',aircraft:[]}))}});
  await s.start();await run();
  assert.equal(s.disconnectButton.hidden,false);
  await s.disconnect();
  assert.deepEqual(asked.at(-1),{path:'/api/live/uam/source',method:'DELETE',body:undefined});
  assert.equal(s.root.dataset.link,'off');
  s.show('twinning');
  assert.equal(s.twinningBody.hidden,true);assert.equal(s.twinningEmpty.hidden,false);
  assert.equal(s.live.emptyText.textContent,'연결된 운용 시스템 없음');
  s.destroy();
});

test('a Twin that does not answer is said so, and an answer that comes after leaving is dropped',async()=>{
  const {s,run}=studio({answers:{'/api/live/uam':new Error('down')}});
  await s.start();await run();
  assert.equal(s.root.dataset.link,'error');assert.equal(s.live.linkLabel.textContent,'서버 응답 없음');
  s.destroy();
  let release;const late=studio({answers:{'/api/live/uam':()=>new Promise(resolve=>{release=resolve;})}});
  await late.s.start();
  const reading=late.timers.shift().fn();
  await new Promise(resolve=>setImmediate(resolve));
  late.s.deactivate();
  release(report());await reading;
  assert.equal(late.s.report,null,'nothing is taken from it');assert.equal(late.timers.length,0,'and no further reading is planned');
});
