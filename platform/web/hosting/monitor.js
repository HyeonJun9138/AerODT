import {readStoredTheme,resolveTheme} from '/account/theme.js';

const $=id=>document.getElementById(id);
const theme=resolveTheme({stored:readStoredTheme(),prefersLight:matchMedia('(prefers-color-scheme: light)').matches});
document.documentElement.dataset.theme=theme;
if(theme==='light')$('brand').src='/account/brand.webp';
const scenes={home:'홈 대기',map:'통합 지도',fleet:'다수 운항',flight:'계획 비행',vdt:'KP2 비행',drone:'비행 시뮬레이션',runway:'고정익',stream:'서버 화면',other:'기타 화면'};
const qualities={auto:'자동',low:'경량',medium:'균형',high:'고화질'};
const presets={balanced:'균형',quality:'고화질',fleet:'다수 비행체',custom:'사용자 지정'};
const reportErrors={network:'연결 오류',timeout:'시간 초과',rate:'전송 간격 제한',format:'형식 오류',unavailable:'수신부 일시 중단',http:'HTTP 오류'};
const date=new Intl.DateTimeFormat('ko-KR',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const clock=new Intl.DateTimeFormat('ko-KR',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const time=s=>clock.format(s*1000);
const value=(n,unit='')=>Number.isFinite(n)?n+unit:'—';
const ms=n=>value(n,' ms');
const write=(id,text)=>{if($(id).textContent!==text)$(id).textContent=text;};
const node=(tag,text,cls)=>{
  const el=document.createElement(tag);
  if(text!=null)el.textContent=text;
  if(cls)el.className=cls;
  return el;
};
let connections=[],now=0,selected=null,auto=true,timer,pending,history=[],historyId=null;
const buttons=new Map();

function address(r){
  if(!r.ip)return '주소 미확인';
  if($('reveal').checked)return r.ip;
  if(r.ip.includes(':'))return r.ip==='::1'?'로컬':r.ip.split(':').slice(0,2).join(':')+'…';
  return r.ip.split('.').slice(0,3).join('.')+'.•••';
}
function reception(r){
  if(r.ended!=null)return ['종료','ended'];
  if(!r.enabled)return ['공유 꺼짐','disabled'];
  if(!r.latest)return ['표본 대기','idle'];
  if(!r.latest.active)return ['백그라운드','idle'];
  if(now-r.seen>16)return ['수신 중단','idle'];
  return ['수신 중','online'];
}
const slow=r=>r.latest?.gaps>0;
function list(){
  const query=$('find').value.trim().toLowerCase(),filter=$('state').value;
  const rows=connections.filter(r=>{
    if(filter && !(filter==='slow'?slow(r):reception(r)[1]===filter))return false;
    return [r.ip,r.device,r.os,r.browser,r.id.slice(-4),scenes[r.latest?.scene]].join(' ').toLowerCase().includes(query);
  });
  write('count',connections.filter(r=>reception(r)[1]==='online').length+'개 수신 중, '+rows.length+'개 표시');
  const target=$('sessions'), ids=new Set(rows.map(r=>r.id));
  for(const [key,button] of buttons)if(!ids.has(key)){button.remove();buttons.delete(key);}
  if(!ids.has(selected)){
    resetRange();
    const live=rows.find(r=>reception(r)[1]==='online' && r.latest.fps!=null);
    selected=(live??rows.find(r=>r.latest)??rows[0])?.id??null;
  }
  for(const [index,row] of rows.entries()){
    let button=buttons.get(row.id);
    if(!button){
      button=node('button');button.type='button';
      button.onclick=()=>{
        if(selected!==row.id)resetRange();
        selected=row.id;paint();
        if(matchMedia('(max-width:870px)').matches)$('detail').scrollIntoView({block:'start'});
        void refresh();
      };
      buttons.set(row.id,button);
    }
    if(target.children[index]!==button)target.insertBefore(button,target.children[index]??null);
    button.setAttribute('aria-pressed',String(row.id===selected));
    const [status,key]=reception(row),sample=row.latest;
    const first=node('div',null,'line'),second=node('small',null,'line'),last=node('small',null,'line');
    const flag=node('span',status);
    if(key==='online')flag.dataset.tone='ok';
    first.append(node('strong',row.device+', '+(scenes[sample?.scene]??'접속')),flag);
    second.append(node('span',address(row)),node('span','#'+row.id.slice(-4)));
    const fps=node('span',sample?value(sample.fps,' FPS')+'  /  '+ms(sample.frame_p95):'측정값 없음');
    if(slow(row))fps.dataset.tone='warn';
    last.append(fps,node('span',time(row.seen)));
    button.replaceChildren(first,second,last);
  }
  return rows.find(r=>r.id===selected);
}

function chart(id,field){
  const svg=$(id),ns='http://www.w3.org/2000/svg';
  svg.setAttribute('viewBox','0 0 268 104');svg.replaceChildren();
  const add=(tag,attrs,label)=>{
    const n=document.createElementNS(ns,tag);
    for(const [key,x]of Object.entries(attrs))n.setAttribute(key,String(x));
    if(label!=null)n.textContent=label;
    svg.append(n);
  };
  const points=history.filter(x=>Number.isFinite(x[field]) && x.active);
  if(!points.length){add('text',{x:134,y:56,'text-anchor':'middle'},'측정값 대기');return;}
  const peak=Math.ceil(Math.max(field==='fps'?30:10,...points.map(x=>x[field]))/10)*10;
  const final=history.at(-1).seen,first=Math.min(final-30,history[0].seen);
  for(const n of [0,.5,1]){
    const y=78-n*66;add('line',{x1:35,x2:265,y1:y,y2:y});
    add('text',{x:31,y:y+4,'text-anchor':'end'},Math.round(n*peak));
  }
  add('text',{x:35,y:99},time(first));
  add('text',{x:265,y:99,'text-anchor':'end'},time(final));
  let d='',prev;
  for(const point of history){
    if(!Number.isFinite(point[field])||!point.active){prev=null;continue;}
    const x=35+228*(point.seen-first)/(final-first),y=78-66*point[field]/peak;
    d+=(prev && point.seen-prev.seen<12 && point.scene===prev.scene?'L':'M')+x.toFixed(1)+' '+y.toFixed(1);
    add('circle',{cx:x,cy:y,r:point.seen===chosen?4:1.8});prev=point;
  }
  add('path',{d});
}

const groups={model:'3D 모델',imagery:'배경 지도',terrain:'지형',city:'건물, 3D 타일',texture:'텍스처'};
let before=null,chosen=null,older=false;
function resetRange(){before=chosen=null;older=false;history=[];}
function bytes(n){
  if(!Number.isFinite(n))return '—';
  return n>=1048576?(n/1048576).toFixed(2)+' MiB':n>=1024?(n/1024).toFixed(1)+' KiB':n+' B';
}
function qualityLabel(row){
  const steps=row.quality_steps;
  if(!steps?.length)return qualities[row.quality]??'—';
  const label=x=>qualities[x.quality]+(x.preset?' / '+presets[x.preset]:'');
  if(steps.length===1)return label(steps[0]);
  return label(steps[0])+(steps.length>2?' → … → ':' → ')+label(steps.at(-1));
}
function qualityDetail(row){
  const steps=row.quality_steps??[];
  $('qualityDetail').hidden=!steps.length;
  if(!steps.length)return;
  write('qualityTime',time(row.seen)+' 수신');
  const rows=steps.map(step=>{
    const tr=node('tr');
    const size=step.render_width?step.render_width+'×'+step.render_height:'—';
    const fps=step.duration>=500?(step.frames*1000/step.duration).toFixed(1):'—';
    for(const v of [qualities[step.quality],fps,size,ms(step.duration),step.frames,
      scenes[step.scene],presets[step.preset]??'—'])tr.append(node('td',v));
    return tr;
  });
  $('qualityRows').replaceChildren(...rows);
  const notes=['변경 순서대로 표시합니다. 0프레임은 그리기 전 변경이며 0.5초 미만은 FPS를 생략합니다.'];
  if(row.lost)notes.push('이전 전송 실패 구간이 포함될 수 있습니다.');
  if(row.quality_omitted)notes.push('이전 '+row.quality_omitted+'개 구간 생략');
  write('qualityHint',notes.join(' '));
}
function pipeline(row){
  const direct=row && row.scene!=='stream';
  $('assets').hidden=!direct;
  $('pick').hidden=!direct;
  if(!direct)return;
  qualityDetail(row);
  write('assetTime',time(row.seen)+(chosen?' 선택 구간':' 마지막 구간'));
  const card=(name,main,text)=>{
    const el=node('article');
    el.append(node('span',name),node('strong',main),node('small',text));
    return el;
  };
  $('pipeline').replaceChildren(
    card('기체 준비 p95',ms(row.model_p95),'준비 '+value(row.model_ready,'대')+', 실패 '+value(row.model_failed,'건')),
    card('지면 대기 최대',value(row.ground_peak,'개'),'대기 '+ms(row.ground_ms)),
    card('건물 대기 최대',value(row.city_peak,'개'),'대기 '+ms(row.city_ms)+', 처리 중 최대 '+value(row.processing_peak,'개')),
    card('그리기 명령 최대',value(row.commands,'개'),'기체 준비 중 최대 '+value(row.model_peak,'대')));
  const rows=[];
  for(const [name,title]of Object.entries(groups)){
    const r=row.resources?.[name];
    if(!r)continue;
    const tr=node('tr');
    for(const v of [title,r.count,bytes(r.bytes),r.cached,r.ttfb,r.body,r.p95,r.maximum,r.slow,r.errors]){
      tr.append(node('td',v??'—'));
    }
    if(r.slow)tr.lastChild.previousSibling.dataset.tone='warn';
    if(r.errors)tr.lastChild.dataset.tone='warn';
    rows.push(tr);
  }
  const note=row.city_ready!=null?'건물 타일 로드 '+row.city_ready+'개, 해제 '+row.city_evicted+'개, 실패 '+row.city_failed+'건':'';
  const codec=({astc:'ASTC 4×4',bc:'BC',webp:'WebP'})[row.city_codec];
  const textures=codec?'건물 '+codec+', 텍스처 '+value(row.city_texture_mib,' MiB')+
    (row.city_paced_frames?', 업로드 분산 '+row.city_paced_frames+'프레임':''):'';
  const files=rows.length?'요청 시간 단위 ms':row.resources?'이 구간에 완료된 파일 요청 없음':'요청 시간 정보 미제공';
  write('resourceHint',[note,textures,files].filter(Boolean).join('   /   '));
  $('files').hidden=!rows.length;
  $('resources').replaceChildren(...rows);
}

function exportRange(){
  if(!history.length)return;
  // The API accepts only enumerations, booleans, numeric fields and the bare
  // file name of a script. Export measurements for this window alone, never
  // connection metadata or IPs.
  const fields=['time_utc','scene','active','duration','width','height','dpr','render_width','render_height','quality',
    'fps','frames','frame_p95','frame_max','gaps','rested','draw_p95','input_p95','commands','packets','packet_p95',
    'packet_max','rtt','lost','network','downlink','stops','jumps','model_peak','model_ready','model_p95','model_failed',
    'ground_peak','ground_ms','city_peak','city_ms','processing_peak','city_ready','city_evicted','city_failed',
    'city_codec','city_texture_mib','city_paced_frames',
    'long_ms','long_draw','long_script','long_style','long_file','long_tiles',
    'long_setup','long_gpu','long_weather_age','gaps100'];
  const keys=['count','bytes','cached','errors','slow','p95','maximum','ttfb','body'];
  const columns=[...fields.map(k=>k==='model_p95'?'model_ready_p95':k),
    ...Object.keys(groups).flatMap(g=>keys.map(k=>g+'_'+k)),
    'report_error','quality_omitted','quality_steps'];
  // Enumerations and numbers only. Keep one CSV row per five-second report.
  const steps=row=>row.quality_steps?.map(s=>[s.scene,s.quality,s.preset,s.duration,s.frames,
    s.render_width,s.render_height,s.end_ago_ms].join('/')).join('|');
  const rows=history.map(row=>[new Date(row.seen*1000).toISOString(),...fields.slice(1).map(k=>row[k]),
    ...Object.keys(groups).flatMap(g=>keys.map(k=>row.resources?.[g]?.[k])),
    row.report_error,row.quality_omitted,steps(row)].join(','));
  const url=URL.createObjectURL(new Blob(['\ufeff',[columns.join(','),...rows].join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const link=node('a');link.href=url;link.download='aerodt-'+selected.slice(-4)+'-'+Math.floor(history[0].seen)+'.csv';
  link.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
}

function paint(){
  const r=list();
  $('auto').setAttribute('aria-pressed',String(auto&&!chosen&&!before));
  $('empty').hidden=!!r;$('detail').hidden=!r;
  if(!r){$('meta').replaceChildren();return;}
  if(historyId!==selected)history=[];
  const details=history.find(x=>x.seen===chosen)??history.at(-1);
  const data=details??r.latest??{}, streaming=data.scene==='stream';
  const [status,flag]=reception(r);
  write('device',r.device+', '+(scenes[data.scene]??'로그인')+'  #'+r.id.slice(-4));
  write('health',chosen||before?'기록 '+time(data.seen??r.seen):status+', '+time(r.seen));
  $('health').dataset.tone=!chosen&&!before&&flag==='online'?'ok':'';
  const meta=[address(r),r.os,r.browser,(r.kind==='developer'?'개발자':'회원')+(streaming?', 화면 전송':', 기기 렌더링'),
    r.latest?(data.standalone?'홈 화면 앱':'브라우저'):null,
    data.width?data.width+'×'+data.height+', DPR '+data.dpr:null,qualities[data.quality],
    date.format(r.opened*1000)+' 접속', r.ended?time(r.ended)+' 종료':null];
  $('meta').replaceChildren(...meta.filter(Boolean).map(text=>node('span',text)));
  write('fps',value(data.fps));
  write('resolution',data.render_width?'그리기 '+data.render_width+'×'+data.render_height:'구간 표본 대기');
  write('gap',ms(data.frame_p95));
  write('miss',r.latest?'50ms 초과 '+value(data.gaps,'회')+', 최대 '+ms(data.frame_max):'—');
  write('input',ms(data.input_p95));
  write('draw',(streaming?'디코딩과 표시 ':'그리기 ')+ms(data.draw_p95));
  write('rtt',ms(data.rtt));
  write('connection',[data.network && data.network.toUpperCase()+'급',
    data.downlink!=null && data.downlink+' Mbps 추정'].filter(Boolean).join(', ')||'망 추정치 미제공');
  const notes=[];
  if(!r.enabled)notes.push('이 로그인에서는 성능 공유를 해제했습니다.');
  else if(!r.latest)notes.push('앱에서 첫 구간을 보내면 측정값이 표시됩니다.');
  else{
    if(!chosen&&!before&&flag!=='online')notes.push('마지막 수신값입니다.');
    if(data.lost)notes.push('통계 요청 '+data.lost+'회 실패'+(data.report_error?', '+reportErrors[data.report_error]:''));
    if(data.duration)notes.push((data.duration/1000).toFixed(1)+'초 측정');
    if(data.rested)notes.push('일시정지 절전 '+data.rested+'프레임');
    if(data.packets)notes.push((streaming?'화면':'상태')+' 수신 '+data.packets+'회, 수신 간격 p95 '+ms(data.packet_p95));
    if(data.tiles>0)notes.push('대기 타일 '+data.tiles+'개');
    if(data.gaps100)notes.push('100ms 초과 '+data.gaps100+'회');
    if(data.long_ms)notes.push('최장 프레임 '+ms(data.long_ms)+', 그리기 '+ms(data.long_draw)+
      (data.long_setup==null?'':' (준비 '+ms(data.long_setup)+' 포함)')+
      (data.long_gpu==null?'':', GPU '+ms(data.long_gpu))+
      (data.long_weather_age==null?'':', 날씨, 시간 변경 후 '+ms(data.long_weather_age))+
      (data.long_script==null?'':', 스크립트 '+ms(data.long_script)+(data.long_file?' '+data.long_file:'')+', 스타일 '+ms(data.long_style))+
      (data.long_tiles?', 대기 타일 '+data.long_tiles+'개':''));
    if(data.stops||data.jumps)notes.push('표시 시계 정지 '+data.stops+'회, 도약 '+data.jumps+'회');
  }
  write('observation',notes.join('   /   '));
  $('older').disabled=!older || !history.length;
  $('latest').disabled=!before&&!chosen;
  $('export').disabled=!history.length;
  pipeline(details);
  write('span',history.length?time(history[0].seen)+' – '+time(history.at(-1).seen)+', '+history.length+'개 구간':'최근 120개 구간 (ms)');
  chart('fpsChart','fps');chart('frameChart','frame_p95');chart('rttChart','rtt');
  const body=document.createDocumentFragment();
  for(const row of [...history].reverse()){
    const tr=node('tr');
    const motion=['vdt','drone','fleet','runway','flight'].includes(row.scene);
    const values=[time(row.seen),row.active?scenes[row.scene]+(row.rested?', 절전':''):'백그라운드',qualityLabel(row),row.fps,value(row.gaps,'회'),row.model_p95,row.ground_peak,row.city_peak,
      row.draw_p95,row.input_p95,row.packet_p95,row.rtt,motion?value(row.stops)+' / '+value(row.jumps):'—'];
    for(const [i,v]of values.entries()){
      const td=node('td',v??'—');
      if(i===0){
        const choose=node('button',v);
        choose.setAttribute('aria-pressed',String(row===details));
        choose.onclick=()=>{
          chosen=row.seen;suspend();paint();
          if(row.scene!=='stream')$('assets').scrollIntoView({block:'nearest'});
          else $('detail').scrollIntoView({block:'start'});
        };
        td.replaceChildren(choose);
      }
      if((i===4&&row.gaps>0)||(i===5&&row.model_p95>=500))td.dataset.tone='warn';
      tr.append(td);
    }
    body.append(tr);
  }
  $('history').replaceChildren(body);
}

let admin;
function schedule(){
  clearTimeout(timer);
  if(auto&&!document.hidden&&($('performance').hidden||(!chosen&&!before)))timer=setTimeout(refresh,5000);
}
function suspend(){
  clearTimeout(timer);pending?.abort();pending=null;
}
function clear(){
  suspend();connections=[];resetRange();selected=historyId=null;$('reveal').checked=false;paint();
  $('history').replaceChildren();$('find').value='';
}
async function refresh(){
  if(document.hidden)return;
  suspend();
  if(admin&&$('performance').hidden){
    await admin.refreshAdmin();
    schedule();
    return;
  }
  const task=pending=new AbortController(),key=selected;
  const timeout=setTimeout(()=>task.abort(),9000);
  try{
    const query=key?'?id='+key+(before?'&before='+before:''):'';
    const response=await fetch('/api/v1/host/performance'+query,{
      signal:task.signal,cache:'no-store',credentials:'same-origin',redirect:'error'});
    if(response.status===401||response.status===403){clear();location.replace('/account');return;}
    if(!response.ok)throw Error();
    const data=await response.json();if(pending!==task)return;
    now=data.now;connections=data.connections;history=data.samples??[];historyId=key;older=data.older;
    if(chosen&&!history.some(row=>row.seen===chosen))chosen=null;
    $('notice').hidden=true;write('updated',time(now)+' 갱신');
    paint();
    if(selected && selected!==key)void refresh();
  }catch{
    if(pending!==task)return;
    write('notice','수신이 지연되고 있습니다. 마지막 갱신 시각을 확인해 주세요.');
    $('notice').hidden=false;
  }finally{
    clearTimeout(timeout);
    if(pending===task){pending=null;schedule();}
  }
}
$('export').onclick=exportRange;
$('older').onclick=()=>{chosen=null;before=history[0].seen;void refresh();};
$('latest').onclick=()=>{chosen=before=null;void refresh();};
$('refresh').onclick=refresh;
$('auto').onclick=()=>{
  auto=Boolean(chosen||before||!auto);
  if(auto){chosen=before=null;void refresh();}
  else clearTimeout(timer);
  $('auto').setAttribute('aria-pressed',String(auto));
};
$('reveal').onchange=paint;
for(const id of ['find','state'])$(id).oninput=()=>{const key=selected;paint();if(selected!==key)void refresh();};
document.addEventListener('visibilitychange',()=>{if(document.hidden)suspend();else void refresh();});
window.addEventListener('pagehide',clear);
window.addEventListener('pageshow',e=>{if(e.persisted)void refresh();});
if($('administration')){
  admin=await import('/account/administration.js');
  admin.start(refresh);
}
void refresh();
