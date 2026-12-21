// What the SDC synchronisation page shows and what it sends, worked out from the body of
// GET /api/sdc (satellites[], bindings[], run, notes[]). No DOM and no requests here.
// A figure that is not known is "—", never 0. What an execution target says about itself
// (its name, its commands) is somebody else's text: it is cut to length and looked up only
// in tables of this file's own.

export const DEFAULTS=Object.freeze({satellite:'SAT-01',kind:'em',host:'127.0.0.1',port:47001});
export const KINDS=Object.freeze([['em','EM'],['sw','SW (검증용 PC)']]);
export const ANSWER_TIMEOUT_MS=5000;
export const START_COMMAND='python reference_operations_sw.py --host 0.0.0.0 --port 47001 --name EM-1';
const KIT_FOLDER='/solutions/satellite/verification/ui/sdc/kit/';
export const KIT=Object.freeze([
  {label:'연동 규격',file:'sdc_ops_link_v1.md',href:`${KIT_FOLDER}sdc_ops_link_v1.md`},
  {label:'기준 운용 SW',file:'reference_operations_sw.py',href:`${KIT_FOLDER}reference_operations_sw.py`},
  {label:'운용 기능 규칙',file:'sdc_operating_functions.py',href:'/api/sdc/kit/sdc_operating_functions.py'},
  {label:'입력 예시',file:'input_example_v1.json',href:`${KIT_FOLDER}input_example_v1.json`},
]);
export const FUNCTION_NAMES=Object.freeze({mission_composition:'임무 편성',observation_analysis:'관측 분석',storage_placement:'저장 배치',transmission_control:'전송 제어'});
export const COMMAND_NAMES=Object.freeze({analyse:'분석',replicate:'복제',send:'전송',drop:'놓음'});
const SOURCE_NAMES=Object.freeze({em:'EM',sw:'SW'});
const RUN_STATES=Object.freeze({ready:'준비',running:'실행 중',paused:'일시정지',finished:'종료'});

const number=value=>typeof value==='number'&&Number.isFinite(value)?value:null;
const named=(table,key)=>typeof key==='string'&&Object.hasOwn(table,key)?table[key]:null;
const word=(value,limit=48)=>typeof value==='string'?value.slice(0,limit):number(value)===null?'':String(value);
const two=value=>String(value).padStart(2,'0');
export const count=value=>number(value)===null?'—':Math.round(value).toLocaleString('ko-KR');
const figure=(value,digits,unit)=>number(value)===null?'—':`${value.toFixed(digits)} ${unit}`;
const sequence=value=>number(value)===null?'#—':`#${value}`;
// A time measured in milliseconds: in ms below a second, in seconds from there.
function span(ms,signed=false){
  if(number(ms)===null)return '—';
  const sign=signed&&ms>0?'+':'';
  if(Math.abs(ms)>=1000)return `${sign}${(ms/1000).toFixed(2)} s`;
  const shown=ms.toFixed(1);
  return `${shown==='-0.0'?'0.0':sign+shown} ms`;
}

// The time of day on this PC's clock, and a simulated time as hours:minutes:seconds.
export function clockTime(unixMs){
  if(number(unixMs)===null)return '—';
  const at=new Date(unixMs);
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}
export function simClock(seconds){
  if(number(seconds)===null||seconds<0)return '—';
  const whole=Math.floor(seconds);
  return `${two(Math.floor(whole/3600))}:${two(Math.floor(whole/60)%60)}:${two(whole%60)}`;
}

// ---- what is chosen
// The satellites of the run, each with who runs its functions if that is not the twin.
export function satelliteChoices(status){
  const list=Array.isArray(status?.satellites)?status.satellites.filter(satellite=>typeof satellite?.id==='string'):[];
  if(!list.length)return [{id:DEFAULTS.satellite,label:DEFAULTS.satellite}];
  return list.map(satellite=>({id:satellite.id,label:named(SOURCE_NAMES,satellite.source)?`${satellite.id} ${named(SOURCE_NAMES,satellite.source)}`:satellite.id}));
}
export function bindingOf(status,satellite){
  return (Array.isArray(status?.bindings)?status.bindings:[]).find(binding=>binding?.satellite_id===satellite)??null;
}
// An address the form may send. Whether the twin may connect there (this PC, the laboratory
// network, a VPN) is the server's to say, in its own words.
export function targetAddress(host,port){
  const text=String(host??'').trim(),parts=text.split('.');
  if(parts.length!==4||!parts.every(part=>/^(0|[1-9]\d{0,2})$/.test(part)&&Number(part)<=255))return {error:'IPv4 주소 확인 필요 (예: 192.168.0.12)'};
  const wanted=typeof port==='number'?port:/^\d+$/.test(String(port??'').trim())?Number(String(port).trim()):NaN;
  if(!Number.isInteger(wanted)||wanted<1024||wanted>65535)return {error:'포트: 1024~65535 사이의 정수'};
  return {host:text,port:wanted};
}

// ---- the line
// What went wrong on the line in a few words of this page's own. The server keeps the exception as Python named it
// ("ConnectionRefusedError: [WinError 1225] …"): that text is the tooltip, never the line itself (DESIGN.md 글).
const LINE_ERRORS=Object.freeze({ConnectionRefusedError:'연결 거부',TimeoutError:'응답 시간 초과',ConnectionResetError:'연결 끊김',
  ConnectionAbortedError:'연결 끊김',BrokenPipeError:'연결 끊김',ValueError:'응답 형식 오류'});
export function lineError(text){
  if(!text)return '';
  const kind=/^([A-Za-z]+Error)\b/.exec(text)?.[1];
  if(kind)return named(LINE_ERRORS,kind)??'연결 실패';
  return /[가-힣]/.test(text)?text:'연결 실패';
}
// Where the line to the chosen satellite's target stands: one word, and what went wrong (`title`: as the server has it).
export function lineState(status,binding,failed=false){
  if(failed)return {level:'unknown',label:'트윈 응답 없음',detail:''};
  if(!status)return {level:'unknown',label:'확인 중',detail:''};
  if(!binding)return {level:'none',label:'지정 안 됨',detail:''};
  const error=word(binding.error,160);
  if(binding.state==='connected')return {level:'connected',label:'연결됨',detail:''};
  // Between attempts the link says "connecting" and still holds why the last one failed.
  if(binding.state==='connecting')return error?{level:'connecting',label:'연결 중',detail:`직전 시도: ${lineError(error)}`,title:error}:{level:'connecting',label:'연결 중',detail:''};
  if(binding.state==='error')return error?{level:'error',label:'오류',detail:lineError(error),title:error}:{level:'error',label:'오류',detail:'—'};
  return {level:'none',label:'닫힘',detail:''};
}
export function twinFacts(status){
  const run=status?.run;
  if(!run)return {state:'—',pace:'—',time:'—'};
  return {state:named(RUN_STATES,run.state)??'—',pace:run.realtime===true?'실시간':number(run.speed)===null?'—':`${run.speed}배속`,time:simClock(run.sim_time_s)};
}
// What the target said it is when it answered the twin's hello.
export function targetFacts(binding){
  if(!binding)return {name:'—',address:'—',software:'—',functions:[]};
  return {name:word(binding.name,64)||'—',address:`${named(SOURCE_NAMES,binding.kind)??'—'} ${word(binding.host,40)}:${word(binding.port,8)}`,
    software:word(binding.software,64)||'—',
    functions:(Array.isArray(binding.functions)?binding.functions:[]).map(name=>named(FUNCTION_NAMES,name)??word(name,40)).filter(Boolean)};
}
// The line's own measurements and the device status the target reports.
export function lineFigures(binding){
  const b=binding??{},device=b.status&&typeof b.status==='object'?b.status:{},age=number(b.status_age_s);
  return {sent:count(b.sent),waiting:count(b.waiting),received:count(b.received),missing:count(b.missing),late:count(b.late),
    troubled:(number(b.missing)??0)>0||(number(b.late)??0)>0,
    latencyLast:span(b.latency_ms?.last),latencyP95:span(b.latency_ms?.p95),clockOffset:span(b.clock_offset_ms,true),
    cpu:number(device.cpu_load)===null?'—':`${(device.cpu_load*100).toFixed(0)} %`,
    memory:number(device.memory_mb)===null?'—':`${count(device.memory_mb)} MB`,temperature:figure(device.temperature_c,1,'°C'),
    age:age===null?'—':`${age.toFixed(1)}초 전`};
}

// ---- what went out and what came back
// The last input sent to the target: which one it was, and the values a person would check.
export function inputFacts(binding){
  const input=binding?.last_input;
  if(!input||typeof input!=='object')return null;
  const message=input.message&&typeof input.message==='object'?input.message:{};
  const satellite=message.satellite??{},resources=message.resources??{};
  const links=Array.isArray(message.links)?message.links:null,data=Array.isArray(message.data)?message.data:null;
  const soc=number(satellite.battery_soc),used=number(resources.storage_used_mb),next=message.next_ground_contact_s,sim=number(message.sim_time_s);
  const up=(links??[]).filter(link=>link?.available===true);
  return {seq:sequence(input.seq),step:number(message.step)===null?'단계 —':`단계 ${count(message.step)}`,injected:input.injected===true,
    kind:input.injected===true?'주입':'실행',at:clockTime(input.at_unix_ms),
    rows:[
      ['배터리',soc===null?'—':`${(soc*100).toFixed(1)} %`],
      ['일조',satellite.sunlit===true?'일조':satellite.sunlit===false?'음영':'—'],
      ['연산',resources.compute_busy===true?'연산 중':resources.compute_busy===false?'쉬는 중':'—'],
      ['저장',used===null?'—':`${count(used)} / ${count(resources.storage_capacity_mb)} MB`],
      ['가용 링크',links?`${up.length} / ${links.length}, 지상 ${up.filter(link=>link.kind==='ground').length}`:'—'],
      ['다음 지상 접속',next===null?'3시간 안에 없음':number(next)===null||sim===null?'—':next<=sim?'지금':`${count(next-sim)} s 뒤`],
      ['보유 데이터',data?`${data.length}건, 미분석 ${data.filter(item=>item?.state==='raw'||item?.state==='analysing').length}`:'—'],
    ]};
}
// One command of an answer as function · command · data id · to / keep.
export function commandRow(command){
  const c=command&&typeof command==='object'?command:{},name=word(c.command),to=word(c.to),role=word(c.function);
  const detail=name==='analyse'?(c.keep===true?'보관':c.keep===false?'버림':'—'):name==='replicate'||name==='send'?(to?`→ ${to}`:'—'):'';
  const seen=name==='analyse'?[number(c.cloud_fraction)===null?'':`운량 ${c.cloud_fraction.toFixed(2)}`,number(c.objects)===null?'':`객체 ${count(c.objects)}`]:[];
  return {function:named(FUNCTION_NAMES,role)??(role||'—'),command:named(COMMAND_NAMES,name)??(name||'—'),data:word(c.data_id)||'—',detail,
    wire:[role,name,...seen].filter(Boolean).join(', ')};
}
// The last answer of the run, or the last answer to an injected input.
export function answerFacts(binding,which='result'){
  const record=which==='injected'?binding?.last_injected:binding?.last_result;
  if(!record||typeof record!=='object')return null;
  return {number:number(record.seq),seq:sequence(record.seq),latency:span(record.latency_ms),at:clockTime(record.at_unix_ms),
    commands:(Array.isArray(record.commands)?record.commands:[]).map(commandRow)};
}
// The session's notes, newest first.
export function recentNotes(status,limit=8){
  return (Array.isArray(status?.notes)?status.notes:[]).slice(-limit).reverse()
    .map(note=>({at:clockTime(note?.at_unix_ms),message:word(note?.message,160)||'—'}));
}

// ---- state injection
export const KEEP='keep';
export const EMPTY_FORM=Object.freeze({battery:'',sunlit:KEEP,busy:KEEP,storage:'',ground:KEEP,contact:'',scene:false,cloud:'0.2',objects:'3',size:'150'});
function typed(text,low,high,refusal){
  const raw=String(text??'').trim();
  if(!raw)return {empty:true};
  const value=Number(raw);
  return Number.isFinite(value)&&value>=low&&value<=high?{value}:{error:refusal};
}
// The body of an injection: only what was set by hand. `simTime` is the run's present
// simulated time; the wire carries the next ground contact as a simulated time, the form
// asks how long until it.
export function injectionBody(form,simTime){
  const body={},sim=number(simTime);
  const battery=typed(form.battery,0,100,'배터리 잔량: 0~100 사이의 수');
  if(battery.error)return {error:battery.error};
  if(!battery.empty)body.battery_soc=Math.round(battery.value*100)/10000;
  if(form.sunlit!==KEEP)body.sunlit=form.sunlit==='yes';
  if(form.busy!==KEEP)body.compute_busy=form.busy==='yes';
  const storage=typed(form.storage,0,1e7,'저장 사용량: 0 이상의 수');
  if(storage.error)return {error:storage.error};
  if(!storage.empty)body.storage_used_mb=storage.value;
  if(form.ground==='yes')body.ground_in_view=true;
  const contact=typed(form.contact,0,1e7-(sim??0),'다음 지상 접속까지: 0 이상의 수');
  if(contact.error)return {error:contact.error};
  if(!contact.empty){
    if(sim===null)return {error:'모사 시각 미수신'};
    body.next_ground_contact_s=Math.round((sim+contact.value)*10)/10;
  }
  if(form.scene){
    const cloud=typed(form.cloud,0,1,''),objects=typed(form.objects,0,1000,''),size=typed(form.size,0,1e5,'');
    if(cloud.value===undefined)return {error:'운량: 0~1 사이의 수'};
    if(objects.value===undefined||!Number.isInteger(objects.value))return {error:'객체 수: 0~1000 사이의 정수'};
    if(size.value===undefined)return {error:'크기: 0~100000 MB 사이의 수'};
    body.scene={cloud_fraction:cloud.value,objects:objects.value,size_mb:size.value};
  }
  if(!Object.keys(body).length)return {error:'주입할 값 하나 이상 필요'};
  return {body};
}
// Why nothing can be sent to the chosen satellite's target now, in a few words, or '' when it can.
export function injectBlock(status,binding,failed=false){
  if(failed)return '트윈 서버 응답 없음';
  if(!status)return '트윈 상태 수신 중';
  if(!binding)return '실행 대상 미지정';
  if(binding.state!=='connected')return '실행 대상 미연결';
  return '';
}
// Where an injection stands: its answer is the one whose number is the number sent.
export function injectionProgress(pending,binding,now){
  if(!pending)return {state:'idle',text:''};
  const answer=binding?.last_injected;
  if(answer&&answer.seq===pending.seq){
    const commands=Array.isArray(answer.commands)?answer.commands.length:0;
    return {state:'answered',text:`#${pending.seq} 응답 받음, ${span(answer.latency_ms)}, 명령 ${commands}건`};
  }
  if(now-pending.sentAt>=ANSWER_TIMEOUT_MS)return {state:'none',text:`#${pending.seq} 응답 없음`};
  return {state:'waiting',text:`#${pending.seq} 응답 대기`};
}

// A refusal in words: where to do it when it must be done on the server's own PC,
// otherwise what the server said.
export function refusal(http,body){
  if(body?.error==='local_only')return '이 PC에서만 설정 가능';
  if(typeof body?.error==='string'&&body.error)return body.error.slice(0,200);
  return `요청 처리 실패 (${http})`;
}
