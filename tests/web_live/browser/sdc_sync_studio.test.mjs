// SatelliteTwin's synchronisation settings: what the page works out from GET /api/sdc,
// what it asks of the twin when a target is named or an input is injected, and its life
// as a studio page.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {ANSWER_TIMEOUT_MS,DEFAULTS,EMPTY_FORM,KINDS,KIT,START_COMMAND,answerFacts,bindingOf,clockTime,commandRow,injectBlock,injectionBody,injectionProgress,
  inputFacts,lineFigures,lineState,recentNotes,refusal,satelliteChoices,simClock,targetAddress,targetFacts,twinFacts}
  from '../../../solutions/satellite/verification/ui/sdc/sync/sdc_sync_model.js';
import {SdcSyncStudio} from '../../../solutions/satellite/verification/ui/sdc/sync/sdc_sync_studio.js';

const repo=name=>new URL(`../../../${name}`,import.meta.url);
const folder='solutions/satellite/verification/ui/sdc/';
const AT=new Date(2026,10,19,12,3,5).getTime();
const FUNCTIONS=['mission_composition','observation_analysis','storage_placement','transmission_control'];
const view=(patch={})=>({type:'input',seq:41,injected:false,step:25,run_id:'SDC-X',sim_time_s:125,utc:'2026-11-20T00:02:05Z',
  satellite:{id:'SAT-01',sunlit:true,battery_soc:.8184},resources:{compute_busy:false,storage_used_mb:300,storage_capacity_mb:4000},
  links:[{to:'SAT-02',kind:'isl',available:true},{to:'SAT-30',kind:'isl',available:false},{to:'GS-DAEJEON',kind:'ground',available:true}],
  next_ground_contact_s:545,data:[{id:'D-00001',state:'raw'},{id:'D-00002',state:'kept'}],...patch});
const binding=(patch={})=>({satellite_id:'SAT-01',kind:'em',host:'127.0.0.1',port:47001,state:'connected',error:null,name:'EM-1',software:'reference_operations_sw/1',
  functions:FUNCTIONS,sent:1204,received:1201,missing:2,late:0,waiting:1,latency_ms:{last:41.3,p95:88},clock_offset_ms:12,
  status:{cpu_load:.4,memory_mb:512,temperature_c:41,clock_unix_ms:AT},status_age_s:3.2,
  last_input:{seq:41,injected:false,at_unix_ms:AT,message:view()},
  last_result:{seq:40,at_unix_ms:AT,latency_ms:41.3,commands:[{function:'observation_analysis',command:'analyse',data_id:'D-00001',keep:true,cloud_fraction:.2,objects:3},
    {function:'transmission_control',command:'send',data_id:'D-00002',to:'GS-DAEJEON'}]},
  last_injected:null,...patch});
const status=(patch={})=>({run:{id:'SDC-X',state:'running',realtime:true,speed:1,sim_time_s:725,sequence:145},
  satellites:[{id:'SAT-01',source:'em'},{id:'SAT-02',source:'sim'}],bindings:[binding()],
  notes:[{at_unix_ms:AT-1000,message:'SAT-01 실행 대상 지정: EM 127.0.0.1:47001'},{at_unix_ms:AT,message:'SAT-01 실행 대상 연결됨 127.0.0.1:47001'}],...patch});

// ---- what the page works out
test('the page starts on SAT-01, an EM at 127.0.0.1:47001, and lists the run\'s satellites with who runs them',()=>{
  assert.deepEqual(DEFAULTS,{satellite:'SAT-01',kind:'em',host:'127.0.0.1',port:47001});
  assert.deepEqual(KINDS,[['em','EM'],['sw','SW (검증용 PC)']]);
  assert.deepEqual(satelliteChoices(null),[{id:'SAT-01',label:'SAT-01'}],'before the twin has answered');
  assert.deepEqual(satelliteChoices(status()),[{id:'SAT-01',label:'SAT-01 EM'},{id:'SAT-02',label:'SAT-02'}]);
  assert.equal(bindingOf(status(),'SAT-01').name,'EM-1');assert.equal(bindingOf(status(),'SAT-02'),null);assert.equal(bindingOf(null,'SAT-01'),null);
});

test('an address is an IPv4 address and a port from 1024, or the reason it is not',()=>{
  assert.deepEqual(targetAddress(' 192.168.0.12 ','47001'),{host:'192.168.0.12',port:47001});
  assert.deepEqual(targetAddress('127.0.0.1',65535),{host:'127.0.0.1',port:65535});
  for(const host of ['','em-1.local','192.168.0','192.168.0.300','1.2.3.4.5','01.2.3.4','http://10.0.0.1'])assert.match(targetAddress(host,47001).error,/IPv4/,host);
  for(const port of [80,1023,65536,'','47001.5','abc',null])assert.match(targetAddress('10.0.0.5',port).error,/포트/,String(port));
});

test('where the line stands is one word, with what went wrong in a few Korean words and the server\'s text on hover',()=>{
  assert.deepEqual(lineState(null,null),{level:'unknown',label:'확인 중',detail:''});
  assert.deepEqual(lineState(status(),null,true),{level:'unknown',label:'트윈 응답 없음',detail:''});
  assert.deepEqual(lineState(status(),null),{level:'none',label:'지정 안 됨',detail:''});
  assert.deepEqual(lineState(status(),binding()),{level:'connected',label:'연결됨',detail:''});
  assert.deepEqual(lineState(status(),binding({state:'connecting'})),{level:'connecting',label:'연결 중',detail:''});
  const refused='ConnectionRefusedError: [WinError 1225] refused';
  assert.deepEqual(lineState(status(),binding({state:'error',error:refused})),{level:'error',label:'오류',detail:'연결 거부',title:refused});
  assert.deepEqual(lineState(status(),binding({state:'connecting',error:refused})),{level:'connecting',label:'연결 중',detail:'직전 시도: 연결 거부',title:refused});
  assert.deepEqual(lineState(status(),binding({state:'error'})),{level:'error',label:'오류',detail:'—'});
  // A raw exception never stands on the page: an unknown one is a failed connection, the server's own Korean is kept.
  const long=lineState(status(),binding({state:'error',error:'x'.repeat(400)}));
  assert.deepEqual([long.detail,long.title.length],['연결 실패',160]);
  assert.deepEqual(['TimeoutError: ','ConnectionResetError: x','ValueError: bad hello','gaierror: [Errno 11001]','OSError: [WinError 10065]','응답이 없습니다']
    .map(error=>lineState(status(),binding({state:'error',error})).detail),['응답 시간 초과','연결 끊김','응답 형식 오류','연결 실패','연결 실패','응답이 없습니다']);
});

test('the twin, the target and the line are told in figures, and nothing known is never zero',()=>{
  assert.deepEqual(twinFacts(status()),{state:'실행 중',pace:'실시간',time:'00:12:05'});
  assert.deepEqual(twinFacts(status({run:{state:'paused',realtime:false,speed:60,sim_time_s:0}})),{state:'일시정지',pace:'60배속',time:'00:00:00'});
  assert.deepEqual(twinFacts(null),{state:'—',pace:'—',time:'—'});
  assert.deepEqual(targetFacts(binding()),{name:'EM-1',address:'EM 127.0.0.1:47001',software:'reference_operations_sw/1',functions:['임무 편성','관측 분석','저장 배치','전송 제어']});
  assert.deepEqual(targetFacts(binding({kind:'sw',name:null,software:null,functions:['constructor','x'.repeat(90)]})),
    {name:'—',address:'SW 127.0.0.1:47001',software:'—',functions:['constructor','x'.repeat(40)]},'a name of the target\'s own is shown as it is, cut to length');
  assert.deepEqual(targetFacts(null),{name:'—',address:'—',software:'—',functions:[]});
  assert.deepEqual(lineFigures(binding()),{sent:'1,204',waiting:'1',received:'1,201',missing:'2',late:'0',troubled:true,latencyLast:'41.3 ms',latencyP95:'88.0 ms',
    clockOffset:'+12.0 ms',cpu:'40 %',memory:'512 MB',temperature:'41.0 °C',age:'3.2초 전'});
  const fresh=lineFigures(binding({sent:0,received:0,missing:0,late:0,waiting:0,latency_ms:{last:null,p95:null},clock_offset_ms:null,status:{},status_age_s:null}));
  assert.deepEqual([fresh.sent,fresh.troubled,fresh.latencyLast,fresh.latencyP95,fresh.clockOffset,fresh.cpu,fresh.memory,fresh.temperature,fresh.age],
    ['0',false,'—','—','—','—','—','—','—'],'a count of none is 0; a figure not measured is no figure');
  assert.deepEqual(Object.values(lineFigures(null)).filter(value=>typeof value==='string'&&value!=='—'),[]);
  assert.equal(lineFigures(binding({clock_offset_ms:-.04})).clockOffset,'0.0 ms','never "-0.0"');
  assert.equal(lineFigures(binding({clock_offset_ms:-3600000,latency_ms:{last:5012.4,p95:999.9}})).clockOffset,'-3600.00 s');
  assert.equal(lineFigures(binding({latency_ms:{last:5012.4,p95:999.9}})).latencyLast,'5.01 s','a long time is told in seconds');
});

test('the last input is told by its number, whether it was injected, and the values a person would check',()=>{
  assert.equal(clockTime(AT),'12:03:05');assert.equal(clockTime(null),'—');assert.equal(simClock(3725.9),'01:02:05');assert.equal(simClock(undefined),'—');
  assert.deepEqual(inputFacts(binding()),{seq:'#41',step:'단계 25',injected:false,kind:'실행',at:'12:03:05',rows:[['배터리','81.8 %'],['일조','일조'],['연산','쉬는 중'],
    ['저장','300 / 4,000 MB'],['가용 링크','2 / 3, 지상 1'],['다음 지상 접속','420 s 뒤'],['보유 데이터','2건, 미분석 1']]});
  const injected=inputFacts(binding({last_input:{seq:42,injected:true,at_unix_ms:AT,message:view({injected:true,satellite:{sunlit:false,battery_soc:.05},
    resources:{compute_busy:true,storage_used_mb:3900,storage_capacity_mb:4000},next_ground_contact_s:null})}}));
  assert.deepEqual([injected.seq,injected.kind,injected.injected],['#42','주입',true]);
  assert.deepEqual(injected.rows.slice(0,4).map(row=>row[1]),['5.0 %','음영','연산 중','3,900 / 4,000 MB']);
  assert.equal(injected.rows[5][1],'3시간 안에 없음');
  assert.deepEqual(inputFacts(binding({last_input:{seq:1,injected:false,at_unix_ms:AT,message:{}}})).rows.map(row=>row[1]),['—','—','—','—','—','—','—']);
  assert.equal(inputFacts(binding({last_input:null})),null);assert.equal(inputFacts(null),null);
});

test('an answer is its delay and each command as function, command, data, to or keep',()=>{
  assert.deepEqual(answerFacts(binding()),{number:40,seq:'#40',latency:'41.3 ms',at:'12:03:05',commands:[
    {function:'관측 분석',command:'분석',data:'D-00001',detail:'보관',wire:'observation_analysis, analyse, 운량 0.20, 객체 3'},
    {function:'전송 제어',command:'전송',data:'D-00002',detail:'→ GS-DAEJEON',wire:'transmission_control, send'}]});
  assert.equal(answerFacts(binding(),'injected'),null,'nothing injected yet');
  assert.equal(answerFacts(binding({last_injected:{seq:9,commands:[],latency_ms:12,at_unix_ms:AT}}),'injected').seq,'#9');
  assert.deepEqual(commandRow({function:'storage_placement',command:'replicate',data_id:'D-00003',to:'SAT-02'}).detail,'→ SAT-02');
  assert.deepEqual([commandRow({function:'storage_placement',command:'drop',data_id:'D-00003'}).command,commandRow({command:'drop'}).detail],['놓음','']);
  assert.equal(commandRow({command:'analyse',data_id:'D-1',keep:false}).detail,'버림');assert.equal(commandRow({command:'analyse',data_id:'D-1'}).detail,'—');
  // A target may answer anything: what is not known is shown as it came, or as nothing known.
  assert.deepEqual(commandRow({function:'toString',command:'burn',data_id:7}),{function:'toString',command:'burn',data:'7',detail:'',wire:'toString, burn'});
  assert.deepEqual(commandRow('send'),{function:'—',command:'—',data:'—',detail:'',wire:''});
  assert.deepEqual(answerFacts(binding({last_result:{seq:3,commands:'none'}})).commands,[]);
});

test('an injection carries only what was set by hand, in the wire\'s own terms',()=>{
  assert.deepEqual(injectionBody(EMPTY_FORM,725),{error:'주입할 값 하나 이상 필요'});
  assert.deepEqual(injectionBody({...EMPTY_FORM,battery:'81.84'},725),{body:{battery_soc:.8184}},'percent becomes a share of one');
  assert.deepEqual(injectionBody({...EMPTY_FORM,battery:'0',sunlit:'no',busy:'yes',storage:'1200.5',ground:'yes',contact:'300'},725),
    {body:{battery_soc:0,sunlit:false,compute_busy:true,storage_used_mb:1200.5,ground_in_view:true,next_ground_contact_s:1025}});
  assert.deepEqual(injectionBody({...EMPTY_FORM,sunlit:'yes',busy:'no'},725),{body:{sunlit:true,compute_busy:false}});
  assert.deepEqual(injectionBody({...EMPTY_FORM,scene:true},725),{body:{scene:{cloud_fraction:.2,objects:3,size_mb:150}}});
  assert.deepEqual(injectionBody({...EMPTY_FORM,cloud:'9',objects:'x'},725),{error:'주입할 값 하나 이상 필요'},'a scene that is not added is not read');
  for(const [patch,said] of [[{battery:'120'},/배터리 잔량/],[{battery:'-1'},/배터리 잔량/],[{storage:'-5'},/저장 사용량/],[{contact:'-1'},/다음 지상 접속/],
    [{scene:true,cloud:'1.5'},/운량/],[{scene:true,cloud:''},/운량/],[{scene:true,objects:'2.5'},/객체 수/],[{scene:true,size:'1e9'},/크기/]])
    assert.match(injectionBody({...EMPTY_FORM,...patch},725).error,said);
  assert.match(injectionBody({...EMPTY_FORM,contact:'60'},undefined).error,/모사 시각/,'the wire wants a simulated time, and none is known yet');
  // Every name sent is one the session's inject() reads.
  const session=readFileSync(repo('platform/server/web_dashboard/sdc_session.py'),'utf8');
  const all=injectionBody({battery:'50',sunlit:'yes',busy:'yes',storage:'1',ground:'yes',contact:'1',scene:true,cloud:'0',objects:'0',size:'1'},0).body;
  for(const key of [...Object.keys(all),...Object.keys(all.scene)])assert.ok(session.includes(`'${key}'`),key);
});

test('an injection waits for the answer with its own number, and gives up saying so after five seconds',()=>{
  const pending={satellite:'SAT-01',seq:7,sentAt:1000};
  assert.equal(ANSWER_TIMEOUT_MS,5000);
  assert.deepEqual(injectionProgress(null,binding(),1000),{state:'idle',text:''});
  assert.deepEqual(injectionProgress(pending,binding(),1200),{state:'waiting',text:'#7 응답 대기'});
  assert.deepEqual(injectionProgress(pending,binding({last_injected:{seq:6,commands:[],latency_ms:9}}),5999),{state:'waiting',text:'#7 응답 대기'},'an older answer is not this one');
  assert.deepEqual(injectionProgress(pending,binding(),6000),{state:'none',text:'#7 응답 없음'});
  assert.deepEqual(injectionProgress(pending,binding({last_injected:{seq:7,commands:[{},{}],latency_ms:38.25}}),1400),{state:'answered',text:'#7 응답 받음, 38.3 ms, 명령 2건'});
  assert.equal(injectionProgress(pending,binding({last_injected:{seq:7,commands:[],latency_ms:7100}}),9000).state,'answered','late is still an answer');
});

test('nothing can be sent without a target that is connected, and the reason is words',()=>{
  assert.equal(injectBlock(status(),binding()),'');
  assert.equal(injectBlock(status(),null),'실행 대상 미지정');
  assert.equal(injectBlock(status(),binding({state:'connecting'})),'실행 대상 미연결');
  assert.match(injectBlock(null,null),/수신 중/);assert.match(injectBlock(status(),binding(),true),/응답 없음/);
  assert.equal(refusal(403,{error:'local_only'}),'이 PC에서만 설정 가능');
  assert.equal(refusal(400,{error:'실행 대상 포트: 1024~65535 사이여야 합니다.'}),'실행 대상 포트: 1024~65535 사이여야 합니다.');
  assert.equal(refusal(502,null),'요청 처리 실패 (502)');
  assert.deepEqual(recentNotes(status()).map(note=>[note.at,note.message]),[['12:03:05','SAT-01 실행 대상 연결됨 127.0.0.1:47001'],['12:03:04','SAT-01 실행 대상 지정: EM 127.0.0.1:47001']]);
  assert.deepEqual(recentNotes(null),[]);
});

test('the kit handed to the other team is really there, and the command is the specification\'s own',()=>{
  assert.deepEqual(KIT.map(item=>[item.label,item.href]),[['연동 규격','/solutions/satellite/verification/ui/sdc/kit/sdc_ops_link_v1.md'],
    ['기준 운용 SW','/solutions/satellite/verification/ui/sdc/kit/reference_operations_sw.py'],['운용 기능 규칙','/api/sdc/kit/sdc_operating_functions.py'],
    ['입력 예시','/solutions/satellite/verification/ui/sdc/kit/input_example_v1.json']]);
  for(const item of KIT.filter(item=>item.href.startsWith('/static/')))assert.ok(existsSync(repo(`${folder}kit/${item.file}`)),item.file);
  assert.ok(readFileSync(repo('communication/web/domains/satellite/sdc_routes.py'),'utf8').includes(`'${KIT[2].href}'`));
  assert.equal(START_COMMAND,'python reference_operations_sw.py --host 0.0.0.0 --port 47001 --name EM-1');
  assert.ok(readFileSync(repo(`${folder}kit/sdc_ops_link_v1.md`),'utf8').includes(START_COMMAND));
});

// ---- the page
const source=readFileSync(repo(`${folder}sync/sdc_sync_studio.js`),'utf8'),model=readFileSync(repo(`${folder}sync/sdc_sync_model.js`),'utf8');
const css=readFileSync(repo(`${folder}sync/sdc_sync.css`),'utf8');

test('the page is the satellite domain\'s own, asks only for the status and its targets, and is drawn from tokens',()=>{
  assert.doesNotMatch(source+model,/domains\/uam|\.\.\/uam\//,'nothing of another domain is imported');
  assert.deepEqual([...source.matchAll(/ from '([^']+)';$/gm)].map(match=>match[1]),['../../../../../../platform/web/shell/icons.js','../../../../../../platform/web/shell/scene_panels.js','./sdc_sync_model.js']);
  assert.doesNotMatch(model,/document|window|fetch\(/,'the model has no page and asks nothing');
  assert.deepEqual([...new Set([...source.matchAll(/\/api\/[a-z/_-]+/g)].map(match=>match[0]))],['/api/sdc','/api/sdc/targets/']);
  assert.doesNotMatch(source,/OrbitScene|orbit_scene|Cesium/,'no 3D scene here');
  assert.doesNotMatch(source,/setInterval|localStorage|sessionStorage/);
  assert.doesNotMatch(css,/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/,'tokens only');
  assert.doesNotMatch(css,/animation|@keyframes/);
  const eased=css.indexOf('@media(prefers-reduced-motion:no-preference){');
  assert.ok(eased>0);assert.equal(css.slice(0,eased).includes('transition'),false);
  assert.equal(css.slice(css.indexOf('}\n',css.indexOf('transition',eased))).includes('transition'),false,'and nowhere after that block');
  assert.equal((source.match(/주입한 입력의 응답은 화면에만 표시, 실행에는 미반영/g)??[]).length,1,'said once');
});

test('a large scene gives the line more of its room and larger words; the narrower rules come after and win where both apply',()=>{
  const large=css.indexOf('@container ssy-scene (min-width:1200px) and (min-height:760px){'),wide=css.indexOf('@container ssy-line (min-width:880px){');
  const narrow=css.indexOf('@container ssy-line (max-width:560px){'),narrowest=css.indexOf('@container ssy-line (max-width:379px){');
  assert.ok(large>0&&wide>large&&narrow>wide&&narrowest>narrow,'in that order');
  assert.match(css.slice(large,wide),/\.ssy-line\{width:min\(100%,1040px\);gap:24px\}/);
  const words=css.slice(wide,narrow);
  for(const rule of [/\.ssy-node__name\{font-size:var\(--adt-text-page\)\}/,/\.ssy-tile strong\{font-size:var\(--adt-text-title\)\}/,/\.ssy-flow__title,\.ssy-state\{font-size:var\(--adt-text-strong\)\}/])
    assert.match(words,rule);
  assert.doesNotMatch(words,/font-size:\s*\d/,'sizes from the shared scale only');
});

function studio({answers={}}={}){
  const host=new FakeElement('div'),asked=[],timers=[];let clock=1_000_000;
  const document={createElement:fakeDocument.createElement,hidden:false};
  const fetch=async(path,options={})=>{
    asked.push({path,method:options.method??'GET',body:options.body?JSON.parse(options.body):undefined});
    const answer=answers[`${options.method??'GET'} ${path}`]??answers[path];
    const value=await (typeof answer==='function'?answer(asked.at(-1)):answer);
    if(value instanceof Error)throw value;
    // `http` is the answer's status code; everything else is its body.
    const {http=200,...body}=value??{};
    return {ok:http<400,status:http,json:async()=>body};
  };
  const s=new SdcSyncStudio({document,window:{},host,fetch,style:async()=>{},now:()=>clock,
    setTimer:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;},clearTimer:timer=>{const at=timers.indexOf(timer);if(at>=0)timers.splice(at,1);}});
  const run=async()=>{const timer=timers.shift();clock+=timer.ms;await timer.fn();await new Promise(resolve=>setImmediate(resolve));return timer;};
  return {s,host,document,asked,timers,run,advance:ms=>{clock+=ms;}};
}
const texts=node=>[...node.walk()].filter(n=>!n.children.length&&n.textContent).map(n=>n.textContent);
const TARGET='/api/sdc/targets/SAT-01',INJECT='/api/sdc/targets/SAT-01/inject';

test('making the page does nothing; started, it reads the twin once a second until it is left or hidden',async()=>{
  const {s,host,document,asked,timers,run}=studio({answers:{'/api/sdc':status()}});
  assert.equal(asked.length+timers.length+host.children.length,0,'no request, no timer, nothing built');
  assert.equal(await s.start(),s);
  assert.equal(host.children.length,1);assert.equal(host.children[0].className,'vs-root ssy-root');
  assert.deepEqual(timers.map(timer=>timer.ms),[0]);
  s.activate();assert.equal(timers.length,1,'a second activate, as on a theme change, starts nothing more');
  await run();
  assert.deepEqual(asked,[{path:'/api/sdc',method:'GET',body:undefined}]);
  assert.deepEqual(timers.map(timer=>timer.ms),[1000]);
  document.hidden=true;await run();
  assert.equal(asked.length,1,'hidden, it does not ask');assert.equal(timers.length,0,'and plans nothing');
  document.hidden=false;s.onVisible();assert.deepEqual(timers.map(timer=>timer.ms),[0],'shown again, it reads at once');
  s.deactivate();assert.equal(timers.length,0);
  s.deactivate();s.activate();assert.equal(timers.length,1,'coming back reads again');
  s.destroy();assert.equal(host.children.length,0);assert.equal(timers.length,0);
});

test('the line fills the page; the connection, the kit, the notes, what went over the line and the injection float as panels',async()=>{
  const {s,run}=studio({answers:{'/api/sdc':status()}});
  await s.start();await run();
  // Without the frame (this bare host) the satellite and the panels' buttons stand in a bar of the page's own.
  const [bar,body]=s.root.children;
  assert.deepEqual([bar.className,body.className],['ssy-bar','ssy-body']);
  assert.equal(bar.querySelector('.ssy-bar__views').children[0],s.ui.satellite);
  assert.deepEqual(bar.querySelectorAll('.adt-float-toggle').map(button=>button.title),['연결','연동 자료','기록','송수신','상태 주입']);
  // At first the connection and what went over the line; the rest a button away.
  assert.deepEqual(['link','kit','notes','exchange','inject'].map(id=>s.panels.isOpen(id)),[true,false,false,true,false]);
  const panel=id=>s.panels.panels.get(id);
  assert.deepEqual(['link','kit','notes','inject'].map(id=>panel(id).panel.parent.dataset.dock),['left','left','left','right']);
  assert.equal(panel('exchange').panel.parent.dataset.dock,'bottom');
  // A panel's head names it (in the order of the docks: left, right, foot); its body does not say it again.
  assert.deepEqual([...s.root.walk()].filter(node=>node.tagName==='H2').map(node=>node.textContent),['연결','연동 자료','기록','상태 주입','송수신']);
  assert.deepEqual([...s.root.walk()].filter(node=>node.tagName==='H3').map(node=>node.textContent),['보낸 입력','받은 명령']);
  assert.deepEqual([panel('link').meta.textContent,panel('inject').meta.textContent,panel('notes').meta.textContent],['SAT-01','SAT-01','2건']);
  assert.deepEqual(panel('link').body.querySelectorAll('.vs-field__label').map(node=>node.textContent),['종류','IPv4 주소','포트']);
  assert.deepEqual(s.ui.kinds.children.map(button=>[button.textContent,button.getAttribute('aria-pressed')]),[['EM','true'],['SW (검증용 PC)','false']]);
  assert.deepEqual([s.ui.satellite.value,s.ui.host.value,s.ui.port.value],['SAT-01','127.0.0.1','47001']);
  assert.deepEqual(panel('kit').body.querySelectorAll('a').map(a=>[a.getAttribute('href'),a.getAttribute('download')]),KIT.map(item=>[item.href,item.file]));
  assert.equal(s.ui.command.textContent,START_COMMAND);
  assert.deepEqual(s.ui.command.querySelectorAll('.ssy-arg').map(node=>node.textContent),['python','reference_operations_sw.py','--host 0.0.0.0','--port 47001','--name EM-1']);
  // The scene: the twin, the arrows and the target, the figures under them, on the page's own ground.
  const stage=body.querySelector('.ssy-stage');
  assert.equal(body.children[0],stage);
  assert.deepEqual(stage.querySelectorAll('.ssy-node').map(node=>node.dataset.node),['twin','target']);
  assert.deepEqual(stage.querySelectorAll('.ssy-flow').map(node=>[node.dataset.dir,node.children[0].textContent]),[['out','모의 운용데이터'],['in','처리 결과와 장비 상태']]);
  assert.deepEqual(stage.querySelectorAll('.ssy-tile').map(node=>node.children[0].textContent),['최근 지연','지연 p95','시계 차','CPU 부하','메모리','온도']);
  assert.equal(stage.querySelector('.ssy-panel'),null,'no box round the picture');
  assert.deepEqual(panel('inject').body.querySelectorAll('.vs-field__label').map(node=>node.textContent),['배터리 잔량','일조','연산 중','저장 사용량','지상국 가시','다음 지상 접속까지','운량','객체 수','크기']);
  assert.deepEqual([s.ui.sunlit,s.ui.busy,s.ui.ground].map(select=>select.children.map(option=>option.textContent)),[['그대로','일조','음영'],['그대로','예','아니오'],['그대로','보임']]);
  assert.deepEqual([s.ui.battery,s.ui.storage,s.ui.contact].map(input=>[input.value,input.placeholder]),[['','그대로'],['','그대로'],['','그대로']]);
  assert.deepEqual(panel('inject').body.querySelectorAll('button').map(button=>button.textContent),['현재 상태 그대로 보내기','주입해서 보내기']);
  assert.equal(s.ui.sceneFields.hidden,true,'the scene is behind its checkbox');
  s.ui.scene.checked=true;s.ui.scene.onchange();assert.equal(s.ui.sceneFields.hidden,false);
  s.destroy();
});

test('in the studio frame the line fills the page: the satellite beside the title, the panels\' buttons at the end, no bar of its own',async()=>{
  const {s,host,run}=studio({answers:{'/api/sdc':status()}});
  // The studio shell's frame (shell/studio_shell.js): two slots in its one bar, and scene().
  const views=new FakeElement('div'),tools=new FakeElement('div');let scene=0;
  host.studioFrame={views,tools,key:'sdc_sync',scene:()=>{scene++;}};
  await s.start();await run();
  assert.equal(scene,1,'the page asks for the whole place under the bar');
  assert.equal(s.root.querySelector('.ssy-bar'),null,'no second bar inside the page');
  assert.deepEqual(views.children.map(node=>node.className),['ssy-bar__views']);
  assert.equal(views.children[0].children[0],s.ui.satellite);
  assert.deepEqual(s.ui.satellite.children.map(option=>option.textContent),['SAT-01 EM','SAT-02']);
  const toggles=tools.querySelectorAll('.adt-float-toggle');
  assert.deepEqual(toggles.map(node=>node.title),['연결','연동 자료','기록','송수신','상태 주입']);
  toggles[4].click();assert.equal(s.panels.isOpen('inject'),true);
  toggles[4].click();assert.equal(s.panels.isOpen('inject'),false);
  s.destroy();
  assert.deepEqual([views.children.length,tools.querySelectorAll('.adt-float-toggle').length],[0,0],'leaving takes its parts out of the bar');
});

test('the line stands in the middle of the room 송수신 really leaves: the panel is measured as it changes, not reserved at its most',async()=>{
  let watched=null,told=null,disconnected=0;
  class Watch{constructor(fn){told=fn;}observe(node){watched=node;}disconnect(){disconnected++;}}
  const s=new SdcSyncStudio({document:{createElement:fakeDocument.createElement,hidden:false},window:{ResizeObserver:Watch},host:new FakeElement('div'),
    fetch:async()=>assert.fail('nothing is asked here'),style:async()=>{},setTimer:()=>({}),clearTimer:()=>{}});
  await s.start();
  const panel=s.panels.panels.get('exchange').panel;
  assert.equal(watched,panel,'송수신 at the foot is watched');
  panel.offsetHeight=124.4;told();
  assert.equal(s.body.style.getPropertyValue('--ssy-foot'),'125px','with no target bound it is short, and the line comes down to it');
  panel.offsetHeight=318;told();assert.equal(s.body.style.getPropertyValue('--ssy-foot'),'318px','and goes up as it grows');
  panel.hidden=true;told();assert.equal(s.body.style.getPropertyValue('--ssy-foot'),'0px');
  // The stylesheet takes the measured height; unmeasured (no ResizeObserver), the most the panel can take. The stage is the
  // room itself, edge to edge with the open panels, so a line taller than its room scrolls there and never under a panel.
  assert.match(css,/\.ssy-body:has\(>\.adt-docks\[data-bottom=open\]\) \.ssy-stage\{bottom:calc\(var\(--ssy-foot,min\(44cqh,360px\)\) \+ var\(--adt-space-3\)\)\}/);
  assert.match(css,/\.ssy-body:has\(>\.adt-docks\[data-left=open\]\) \.ssy-stage\{left:calc\(var\(--adt-dock-left\) \+ var\(--adt-space-3\)\)\}/);
  assert.match(css,/\.ssy-body:has\(>\.adt-docks\[data-right=open\]\) \.ssy-stage\{right:calc\(var\(--adt-dock-right\) \+ var\(--adt-space-3\)\)\}/);
  assert.match(css,/\.ssy-stage\{position:absolute;inset:0;[^}]*align-content:safe center;overflow:auto;/,'centred while it fits, scrolled from the top when not');
  assert.doesNotMatch(css,/\.ssy-stage\{padding-(left|right|bottom):/,'no panel\'s room kept as padding the line could scroll under');
  s.destroy();assert.equal(disconnected,1,'let go with the page');
});

test('기록 with nothing in it is one whole line, also under the taller panels of its dock',async()=>{
  const {s,run}=studio({answers:{'/api/sdc':status({notes:[]})}});
  await s.start();await run();
  assert.deepEqual(s.ui.notes.children.map(node=>[node.className,node.textContent]),[['ssy-empty','기록 없음']]);
  // A one-line panel in a dock with 연결 and 연동 자료 does not give way below its line.
  assert.match(css,/\.ssy-body \.adt-float\[data-panel="notes"\]:has\(\.ssy-notes:empty,\.ssy-notes>li\.ssy-empty:only-child\)\{flex-shrink:0\}/);
  s.destroy();
});

test('the line of the chosen satellite is drawn with what the server measures on it',async()=>{
  const {s,run}=studio({answers:{'/api/sdc':status()}});
  await s.start();
  assert.equal(s.ui.lineState.textContent,'확인 중','before the first reading');assert.equal(s.root.dataset.line,'unknown');
  assert.equal(s.ui.notes.children.length,0,'no reading yet is not "no notes"');assert.equal(s.ui.sendAsIs.disabled,true);
  assert.deepEqual([s.ui.twinRun,s.ui.targetName,s.ui.latencyLast].map(node=>node.textContent),['—, —','—','—']);
  await run();
  assert.deepEqual(s.ui.satellite.children.map(option=>[option.value,option.textContent]),[['SAT-01','SAT-01 EM'],['SAT-02','SAT-02']]);
  assert.equal(s.root.dataset.line,'connected');assert.equal(s.ui.lineState.textContent,'연결됨');assert.equal(s.ui.lineDetail.textContent,'');
  assert.deepEqual([s.ui.twinSatellite,s.ui.twinRun,s.ui.twinTime].map(node=>node.textContent),['SAT-01','실행 중, 실시간','모사 00:12:05']);
  assert.deepEqual([s.ui.targetName,s.ui.targetAddress,s.ui.targetSoftware].map(node=>node.textContent),['EM-1','EM 127.0.0.1:47001','reference_operations_sw/1']);
  assert.deepEqual(s.ui.functions.children.map(node=>node.textContent),['임무 편성','관측 분석','저장 배치','전송 제어']);
  assert.equal(s.ui.flowOut.textContent,'보냄 1,204, 응답 대기 1');assert.equal(s.ui.flowIn.textContent,'받음 1,201, 누락 2, 늦음 0');
  assert.equal(s.ui.flowIn.dataset.troubled,'true');
  assert.deepEqual(['latencyLast','latencyP95','clockOffset','cpu','memory','temperature','age'].map(key=>s.ui[key].textContent),
    ['41.3 ms','88.0 ms','+12.0 ms','40 %','512 MB','41.0 °C','3.2초 전']);
  // What went out and what came back.
  assert.equal(s.ui.inputTag.textContent,'실행');assert.equal(s.ui.inputTag.dataset.injected,'false');assert.equal(s.ui.inputMeta.textContent,'#41, 단계 25, 12:03:05');
  assert.deepEqual(s.ui.inputRows.children.map(node=>node.textContent),['배터리','81.8 %','일조','일조','연산','쉬는 중','저장','300 / 4,000 MB','가용 링크','2 / 3, 지상 1',
    '다음 지상 접속','420 s 뒤','보유 데이터','2건, 미분석 1']);
  assert.equal(s.ui.inputEmpty.hidden,true);
  assert.equal(s.ui.answerMeta.textContent,'#40, 지연 41.3 ms, 12:03:05');
  assert.deepEqual(s.ui.commands.children.map(row=>row.children.map(cell=>cell.textContent)),[['관측 분석','분석','D-00001','보관'],['전송 제어','전송','D-00002','→ GS-DAEJEON']]);
  assert.equal(s.ui.commands.children[0].getAttribute('title'),'observation_analysis, analyse, 운량 0.20, 객체 3');
  s.ui.answerViews.children[1].click();
  assert.equal(s.ui.commands.hidden,true);assert.equal(s.ui.answerEmpty.textContent,'주입 응답 없음');
  assert.deepEqual(s.ui.notes.children.map(row=>row.children.map(cell=>cell.textContent)),[['12:03:05','SAT-01 실행 대상 연결됨 127.0.0.1:47001'],['12:03:04','SAT-01 실행 대상 지정: EM 127.0.0.1:47001']]);
  // The page's one primary action is sending, now that the line is up.
  assert.match(s.ui.sendInjected.className,/adt-btn--primary/);assert.doesNotMatch(s.ui.connect.className,/adt-btn--primary/);
  assert.equal(s.ui.sendAsIs.disabled,false);assert.equal(s.ui.injectReason.textContent,'');
  s.destroy();
});

test('a satellite with no target says so, shows no figure, and cannot be sent to; the reason is on the page',async()=>{
  const {s,asked,run}=studio({answers:{'/api/sdc':status()}});
  await s.start();await run();
  s.ui.satellite.value='SAT-02';s.ui.satellite.onchange();
  assert.equal(s.root.dataset.line,'none');assert.equal(s.ui.lineState.textContent,'지정 안 됨');
  assert.deepEqual([s.ui.twinSatellite,s.ui.targetName,s.ui.targetAddress,s.ui.targetSoftware,s.ui.flowOut,s.ui.flowIn].map(node=>node.textContent),['SAT-02','—','—','—','—','—']);
  assert.deepEqual(['latencyLast','latencyP95','clockOffset','cpu','memory','temperature','age'].map(key=>s.ui[key].textContent),Array(7).fill('—'));
  assert.equal(s.ui.inputEmpty.hidden,false);assert.equal(s.ui.inputRows.hidden,true);assert.equal(s.ui.inputTag.hidden,true);
  assert.equal(s.ui.answerEmpty.textContent,'받은 응답 없음');
  assert.deepEqual([s.ui.sendAsIs.disabled,s.ui.sendInjected.disabled],[true,true]);
  assert.equal(s.ui.injectReason.textContent,'실행 대상 미지정');
  assert.equal(s.ui.release.disabled,true);assert.equal(s.ui.release.title,'지정된 실행 대상 없음');
  assert.match(s.ui.connect.className,/adt-btn--primary/,'naming a target is the thing to do');
  await s.send(false);await s.send(true);
  assert.equal(asked.length,1,'and pressing through asks nothing');
  s.destroy();
});

test('a line that is being connected or has failed says which, the error in a few words and as the server has it on hover',async()=>{
  let current=status({bindings:[binding({state:'connecting',name:null,software:null,functions:[],last_input:null,last_result:null})]});
  const {s,run}=studio({answers:{'/api/sdc':()=>current}});
  await s.start();await run();
  assert.equal(s.root.dataset.line,'connecting');assert.equal(s.ui.lineState.textContent,'연결 중');assert.equal(s.ui.lineState.dataset.level,'connecting');
  assert.equal(s.ui.targetName.textContent,'—');assert.equal(s.ui.injectReason.textContent,'실행 대상 미연결');
  current=status({bindings:[binding({state:'error',error:'TimeoutError: '})]});
  await run();
  assert.equal(s.root.dataset.line,'error');assert.equal(s.ui.lineState.textContent,'오류');assert.equal(s.ui.lineDetail.textContent,'응답 시간 초과');
  assert.equal(s.ui.lineDetail.title,'TimeoutError: ');
  assert.equal(s.ui.sendInjected.disabled,true);
  current=status();await run();
  assert.deepEqual([s.ui.lineDetail.textContent,s.ui.lineDetail.title],['',''],'connected again: nothing left over');
  s.destroy();
});

test('connecting names the target of the chosen satellite, and the answer is the newest reading',async()=>{
  let current=status({bindings:[],satellites:[{id:'SAT-01',source:'sim'},{id:'SAT-02',source:'sim'}]});
  const {s,asked,timers,run}=studio({answers:{'/api/sdc':()=>current,
    'PUT /api/sdc/targets/SAT-02':request=>(current=status({bindings:[binding({satellite_id:'SAT-02',...request.body,state:'connecting',name:null,last_input:null,last_result:null})]}))}});
  await s.start();await run();
  s.ui.satellite.value='SAT-02';s.ui.satellite.onchange();
  s.ui.kinds.children[1].click();s.ui.host.value=' 192.168.0.12 ';s.ui.port.value='47002';
  await s.connect();
  assert.deepEqual(asked.at(-1),{path:'/api/sdc/targets/SAT-02',method:'PUT',body:{kind:'sw',host:'192.168.0.12',port:47002}});
  assert.equal(s.ui.lineState.textContent,'연결 중','shown from the answer, before the next reading');
  assert.equal(s.ui.targetAddress.textContent,'SW 192.168.0.12:47002');assert.equal(s.ui.release.disabled,false);
  assert.deepEqual(timers.map(timer=>timer.ms),[250],'and read again soon');
  assert.deepEqual([s.ui.host.value,s.ui.port.value,s.ui.kinds.children[1].getAttribute('aria-pressed')],['192.168.0.12','47002','true']);
  // What is typed afterwards is not written over by the next reading.
  s.ui.host.value='10.0.0.9';await run();
  assert.equal(s.ui.host.value,'10.0.0.9');
  // Enter in the address connects too.
  s.ui.host.onkeydown({key:'a'});s.ui.host.onkeydown({key:'Enter'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(asked.at(-1).body,{kind:'sw',host:'10.0.0.9',port:47002});
  s.destroy();
});

test('an address that cannot be one is said so and nothing is asked',async()=>{
  const {s,asked,run}=studio({answers:{'/api/sdc':status({bindings:[]})}});
  await s.start();await run();
  s.ui.host.value='em-1.local';await s.connect();
  assert.match(s.ui.linkNotice.textContent,/IPv4/);
  s.ui.host.value='10.0.0.5';s.ui.port.value='80';await s.connect();
  assert.match(s.ui.linkNotice.textContent,/포트/);
  assert.equal(asked.length,1,'only the reading');
  s.destroy();
});

test('from another PC it says where to do it; any other refusal is in the server\'s words',async()=>{
  const away=studio({answers:{'/api/sdc':status(),[`PUT ${TARGET}`]:{http:403,error:'local_only'},[`DELETE ${TARGET}`]:{http:403,error:'local_only'},[`POST ${INJECT}`]:{http:403,error:'local_only'}}});
  await away.s.start();await away.run();
  await away.s.connect();assert.equal(away.s.ui.linkNotice.textContent,'이 PC에서만 설정 가능');
  await away.s.release();assert.equal(away.s.ui.linkNotice.textContent,'이 PC에서만 설정 가능');
  assert.equal(away.s.ui.lineState.textContent,'연결됨','and nothing shown has changed');
  await away.s.send(false);assert.equal(away.s.ui.injectNotice.textContent,'이 PC에서만 설정 가능');
  assert.equal(away.s.pending,null);assert.equal(away.s.ui.connect.disabled,false,'the buttons work again');
  const words='실행 대상 주소: 이 PC이거나 내부망·VPN 주소여야 합니다.';
  const refused=studio({answers:{'/api/sdc':status(),[`PUT ${TARGET}`]:{http:400,error:words},[`POST ${INJECT}`]:{http:400,error:'실행 대상이 연결되어 있지 않습니다.'}}});
  await refused.s.start();await refused.run();
  refused.s.ui.host.value='8.8.8.8';await refused.s.connect();
  assert.equal(refused.s.ui.linkNotice.textContent,words);
  await refused.s.send(false);assert.equal(refused.s.ui.injectNotice.textContent,'실행 대상이 연결되어 있지 않습니다.');
  const down=studio({answers:{'/api/sdc':status(),[`PUT ${TARGET}`]:new Error('network')}});
  await down.s.start();await down.run();await down.s.connect();
  assert.equal(down.s.ui.linkNotice.textContent,'network');
  away.s.destroy();refused.s.destroy();down.s.destroy();
});

test('releasing takes the target away, and the line says none is named',async()=>{
  let current=status();
  const {s,asked,run}=studio({answers:{'/api/sdc':()=>current,[`DELETE ${TARGET}`]:()=>(current=status({bindings:[],satellites:[{id:'SAT-01',source:'sim'},{id:'SAT-02',source:'sim'}]}))}});
  await s.start();await run();
  assert.equal(s.ui.release.disabled,false);
  await s.release();
  assert.deepEqual(asked.at(-1),{path:TARGET,method:'DELETE',body:undefined});
  assert.equal(s.ui.lineState.textContent,'지정 안 됨');assert.equal(s.ui.sendAsIs.disabled,true);
  assert.deepEqual(s.ui.satellite.children.map(option=>option.textContent),['SAT-01','SAT-02']);
  assert.deepEqual([s.ui.host.value,s.ui.port.value],['127.0.0.1','47001'],'the address stays in the form, ready to connect again');
  s.destroy();
});

test('sending the present state posts an empty body; its answer is the one with the number returned',async()=>{
  let current=status({bindings:[binding({last_injected:{seq:6,commands:[],latency_ms:9,at_unix_ms:AT}})]});
  const {s,asked,timers,run,advance}=studio({answers:{'/api/sdc':()=>current,[`POST ${INJECT}`]:{seq:7,binding:binding()}}});
  await s.start();await run();
  assert.equal(s.ui.progress.hidden,true);
  await s.send(false);
  assert.deepEqual(asked.at(-1),{path:INJECT,method:'POST',body:{}});
  assert.deepEqual([s.ui.progress.hidden,s.ui.progress.dataset.state,s.ui.progress.textContent],[false,'waiting','#7 응답 대기']);
  assert.equal(s.ui.answerViews.children[1].getAttribute('aria-pressed'),'true','the pane turns to injected answers');
  assert.equal(s.ui.answerMeta.textContent,'#6 (이전 주입), 지연 9.0 ms, 12:03:05','still the one before, and said to be');
  assert.deepEqual(timers.map(timer=>timer.ms),[250]);
  await run();assert.equal(s.ui.progress.textContent,'#7 응답 대기');
  current=status({bindings:[binding({last_input:{seq:7,injected:true,at_unix_ms:AT,message:view({seq:7,injected:true})},
    last_injected:{seq:7,at_unix_ms:AT,latency_ms:38.25,commands:[{function:'storage_placement',command:'replicate',data_id:'D-00001',to:'SAT-02'}]}})]});
  await run();
  assert.deepEqual([s.ui.progress.dataset.state,s.ui.progress.textContent],['answered','#7 응답 받음, 38.3 ms, 명령 1건']);
  assert.equal(s.ui.answerMeta.textContent,'#7, 지연 38.3 ms, 12:03:05');
  assert.deepEqual(s.ui.commands.children.map(row=>row.children.map(cell=>cell.textContent)),[['저장 배치','복제','D-00001','→ SAT-02']]);
  assert.equal(s.ui.inputTag.textContent,'주입');assert.equal(s.ui.inputTag.dataset.injected,'true');
  // The run's own last answer is still a press away.
  s.ui.answerViews.children[0].click();assert.equal(s.ui.answerMeta.textContent,'#40, 지연 41.3 ms, 12:03:05');
  // Another satellite's page says nothing of this injection.
  s.ui.satellite.value='SAT-02';s.ui.satellite.onchange();assert.equal(s.ui.progress.hidden,true);
  advance(0);s.destroy();
});

test('an injection that is not answered within five seconds says so',async()=>{
  const {s,run}=studio({answers:{'/api/sdc':status(),[`POST ${INJECT}`]:{seq:12,binding:binding()}}});
  await s.start();await run();
  await s.send(false);
  await run();await run();await run();await run();
  assert.equal(s.ui.progress.textContent,'#12 응답 대기','3.25 s on');
  await run();await run();
  assert.deepEqual([s.ui.progress.dataset.state,s.ui.progress.textContent],['none','#12 응답 없음']);
  assert.equal(s.ui.answerEmpty.textContent,'주입 응답 없음');
  s.destroy();
});

test('injecting sends only the values set by hand, and none set is said so without asking',async()=>{
  const {s,asked,run}=studio({answers:{'/api/sdc':status(),[`POST ${INJECT}`]:{seq:8,binding:binding()}}});
  await s.start();await run();
  await s.send(true);
  assert.equal(s.ui.injectNotice.textContent,'주입할 값 하나 이상 필요');assert.equal(asked.length,1);
  s.ui.battery.value='55';s.ui.sunlit.value='no';s.ui.ground.value='yes';s.ui.contact.value='300';
  s.ui.scene.checked=true;s.ui.scene.onchange();s.ui.cloud.value='0.6';s.ui.objects.value='12';
  await s.send(true);
  assert.deepEqual(asked.at(-1),{path:INJECT,method:'POST',body:{battery_soc:.55,sunlit:false,ground_in_view:true,next_ground_contact_s:1025,
    scene:{cloud_fraction:.6,objects:12,size_mb:150}}});
  assert.equal(s.ui.injectNotice.textContent,'');assert.equal(s.ui.progress.textContent,'#8 응답 대기');
  s.ui.battery.value='150';await s.send(true);
  assert.match(s.ui.injectNotice.textContent,/배터리 잔량/);assert.equal(asked.filter(request=>request.method==='POST').length,1);
  s.destroy();
});

test('one request at a time: a second press while the first is out asks nothing more',async()=>{
  let release;
  const {s,asked,run}=studio({answers:{'/api/sdc':status(),[`POST ${INJECT}`]:()=>new Promise(resolve=>{release=resolve;})}});
  await s.start();await run();
  const first=s.send(false);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual([s.ui.sendAsIs.disabled,s.ui.sendInjected.disabled,s.ui.connect.disabled,s.ui.release.disabled],[true,true,true,true]);
  await s.send(false);await s.connect();
  assert.equal(asked.filter(request=>request.method!=='GET').length,1);
  release({seq:3,binding:binding()});await first;
  assert.equal(s.ui.sendAsIs.disabled,false);assert.equal(s.ui.progress.textContent,'#3 응답 대기');
  s.destroy();
});

test('a twin that does not answer is said so, and an answer that comes after leaving is dropped',async()=>{
  let current=status();
  const {s,run}=studio({answers:{'/api/sdc':()=>current}});
  await s.start();await run();
  current=new Error('down');await run();
  assert.equal(s.root.dataset.line,'unknown');assert.equal(s.ui.lineState.textContent,'트윈 응답 없음');assert.equal(s.ui.twinRun.textContent,'응답 없음');
  assert.equal(s.ui.sendAsIs.disabled,true);assert.match(s.ui.injectReason.textContent,/응답 없음/);
  current={http:500,error:'boom'};await run();assert.equal(s.ui.lineState.textContent,'트윈 응답 없음');
  current={http:200,unexpected:true};await run();assert.equal(s.ui.lineState.textContent,'트윈 응답 없음','something that is not a status is not taken for one');
  current=status();await run();assert.equal(s.ui.lineState.textContent,'연결됨');
  s.destroy();
  // Leaving while a reading or a request is on its way.
  let release;const late=studio({answers:{'/api/sdc':()=>new Promise(resolve=>{release=resolve;})}});
  await late.s.start();
  const reading=late.timers.shift().fn();
  await new Promise(resolve=>setImmediate(resolve));
  late.s.deactivate();release(status());await reading;
  assert.equal(late.s.status,null,'nothing is taken from it');assert.equal(late.timers.length,0,'and no further reading is planned');
  let answer;const sent=studio({answers:{'/api/sdc':status(),[`POST ${INJECT}`]:()=>new Promise(resolve=>{answer=resolve;})}});
  await sent.s.start();await sent.run();
  const sending=sent.s.send(false);
  await new Promise(resolve=>setImmediate(resolve));
  sent.s.deactivate();answer({seq:5,binding:binding()});await sending;
  assert.equal(sent.s.pending,null);assert.equal(sent.timers.length,0);assert.equal(sent.s.busy,false,'and the page is free when it is entered again');
});

test('the start command can be copied, and where it cannot it is selected instead',async()=>{
  const {s,timers,run}=studio({answers:{'/api/sdc':status()}});
  await s.start();await run();
  const written=[];s.window={navigator:{clipboard:{writeText:async text=>{written.push(text);}}}};
  await s.copy();
  assert.deepEqual(written,[START_COMMAND]);assert.equal(s.ui.copy.textContent,'복사됨');
  const back=timers.splice(timers.findIndex(timer=>timer.ms===1600),1)[0];back.fn();assert.equal(s.ui.copy.textContent,'복사');
  const selected=[];s.window={getSelection:()=>({selectAllChildren:node=>selected.push(node)})};
  await s.copy();
  assert.deepEqual(selected,[s.ui.command]);assert.equal(s.ui.copy.textContent,'선택됨');
  s.deactivate();assert.equal(s.ui.copy.textContent,'복사');assert.equal(timers.length,0,'leaving stops that too');
});
