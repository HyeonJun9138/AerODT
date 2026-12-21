const $=id=>document.getElementById(id);
const text=(id,value)=>{$(id).textContent=value;};
const fmt=n=>n==null?'—':n.toLocaleString('ko-KR');
const clock=new Intl.DateTimeFormat('ko-KR',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'Asia/Seoul'});
const stamp=s=>clock.format(s*1000);
const dateText=n=>stamp(n*60);
function bytes(n){
  if(!Number.isFinite(n))return '—';
  let i=0;
  while(n>=1024&&i<4){n/=1024;i++;}
  return n.toFixed(i>1?2:0)+' '+['B','KiB','MiB','GiB','TiB'][i];
}

function plot(id,data,minute,bars){
  const svg=$(id);
  svg.setAttribute('viewBox','0 0 550 160');
  const group=document.createDocumentFragment();
  const add=(tag,attrs,label)=>{
    const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);
    if(label!=null)el.textContent=label;
    group.append(el);
    return el;
  };
  const start=minute-1439,counts=Array(24).fill(0);
  for(const row of data){
    const i=Math.floor((row.minute-start)/60);
    if(i>=0&&i<24)counts[i]+=row.logins;
  }
  const max=bars?Math.max(2,Math.ceil(Math.max(...counts)/2)*2):100;
  const x=m=>41+490*(m-start)/1440,y=n=>131-117*n/max;
  for(let i=0;i<=2;i++){
    const value=max*i/2;
    add('line',{x1:41,x2:531,y1:y(value),y2:y(value)});
    add('text',{x:34,y:y(value)+4,'text-anchor':'end'},value+(bars?'':'%'));
  }
  for(let i=0;i<=4;i++){
    const m=start+i*360;
    add('text',{x:x(m),y:154,'text-anchor':i===4?'end':i?'middle':'start'},dateText(m));
  }
  if(bars){
    counts.forEach((n,i)=>{
      const m=start+i*60;
      const bar=add('rect',{x:x(m)+3,y:y(n),width:15,height:131-y(n),rx:2});
      bar.append(add('title',{},dateText(m)+' – '+dateText(m+60)+' · '+n+'회'));
    });
  }else{
    for(const k of ['cpu','memory','disk']){
      let d='',last=null;
      for(const row of data){
        if(!Number.isFinite(row[k]))continue;
        d+=(last&&row.minute-last.minute<=2?'L':'M')+x(row.minute).toFixed(1)+' '+y(row[k]).toFixed(1);
        last=row;
      }
      add('path',{d,class:k});
      if(last)add('circle',{cx:x(last.minute),cy:y(last[k]),r:3,class:k});
    }
  }
  svg.replaceChildren(group);
}

function overview(data){
  const n=Math.floor(data.uptime/60);
  text('uptime','서버 실행 '+Math.floor(n/60)+'시간 '+n%60+'분 · HTTP 응답 '+fmt(data.responses)+'건 · 5xx 오류 '+fmt(data.errors)+'건');
  text('active-value',fmt(data.sessions));
  text('account-count','등록 계정 '+fmt(data.members)+'개');
  text('login-count',data.performance_bytes==null?'—':fmt(data.history.reduce((n,r)=>n+r.logins,0)));
  text('report-count','보관 중인 접속 창 '+fmt(data.connections)+'개');
  text('cpu-value',data.cpu.toFixed(1)+'%');
  text('process-value','서버 프로세스 메모리 '+bytes(data.process));
  text('ram-value',data.ram.toFixed(1)+'%');
  text('ram-detail','전체 '+bytes(data.ram_total));
  const used=data.disk_total-data.disk_free,pct=100*used/data.disk_total;
  $('usage-ring').setAttribute('stroke-dasharray',pct+' 100');
  text('storage-pct',pct.toFixed(1)+'%');
  text('capacity-free',bytes(data.disk_free));text('capacity-used',bytes(used));text('capacity-total',bytes(data.disk_total));
  const total=data.accounts_bytes+(data.performance_bytes??0);
  text('db-total',data.performance_bytes==null?'성능 DB 미연결':'합계 '+bytes(total));
  for(const [key,size] of [['users',data.accounts_bytes],['records',data.performance_bytes]]){
    text(key+'-size',bytes(size));$(key+'-bar').value=total?size/total:0;
  }
  text('retention','최근 24시간 성능 표본 '+fmt(data.samples)+'개 · 최대 60,000개 보관');
  text('load-note',data.history.some(r=>r.cpu!=null)?'최근 24시간 · 빈 구간은 기록이 없습니다.':'첫 측정 대기 중');
  plot('load-plot',data.history,Math.floor(data.now/60),false);
  plot('login-plot',data.history,Math.floor(data.now/60),true);
}

let accounts=[],selected=null,view='',last='',task;
function message(value,error=false){
  text('admin-status',value);$('admin-status').hidden=!value;
  $('admin-status').dataset.error=String(error);
}
function members(){
  const q=$('member-query').value.trim().toLowerCase();
  const filtered=accounts.filter(row=>(row.name+' '+row.email).toLowerCase().includes(q));
  text('member-count','계정 '+filtered.length+' / '+accounts.length);
  const nodes=filtered.map(row=>{
    const line=document.createElement('div');line.className='member-row';
    for(const value of [row.name,row.email,row.master?'마스터':'회원',row.setup?'최초 변경 필요':'설정 완료']){
      const cell=document.createElement('span');cell.textContent=value;line.append(cell);
    }
    line.children[2].dataset.master=String(row.master);
    if(!row.master){
      const button=document.createElement('button');
      button.textContent='삭제';button.className='danger';button.setAttribute('aria-label',row.email+' 삭제');
      button.onclick=()=>openAction(row);line.append(button);
    }
    return line;
  });
  $('member-list').replaceChildren(...nodes);
  if(!nodes.length)text('member-list','검색 결과가 없습니다.');
}
const providerInfo={
  cesium:['Cesium ion','3D 건물과 지형','액세스 토큰'],
  vworld:['브이월드','국내 지도, 건물과 공역','API 키'],
  opensky:['OpenSky','실시간 항공기 위치','클라이언트 시크릿'],
  datago:['공공데이터포털','국내 공역 데이터','인증키'],
};
let editing=null,providerSnapshot='';
function providers(data){
  const snapshot=JSON.stringify(data);
  if(snapshot===providerSnapshot)return;
  const labels={saved:'등록됨',missing:'미등록',invalid:'확인 필요',external:'환경 변수',pending:'재시작 대기'};
  let count=0;
  const lines=Object.entries(data.providers).map(([name,row])=>{
    const [title,description]=providerInfo[name];
    const line=document.createElement('div'),info=document.createElement('div');
    const titleEl=document.createElement('strong'),hint=document.createElement('small');
    const badge=document.createElement('span'),button=document.createElement('button');
    const state=row.pending?'pending':row.state;
    if(['saved','external'].includes(row.state))count++;
    line.className='provider-row';titleEl.textContent=title;hint.textContent=description;
    info.append(titleEl,hint);
    badge.className='provider-state';badge.dataset.state=state;badge.textContent=labels[state];
    button.disabled=!data.writable||state==='external';
    button.textContent=button.disabled?'읽기 전용':row.state==='missing'?'등록':'교체';
    button.setAttribute('aria-label',title+' '+button.textContent);
    button.onclick=()=>openAction(null,{name,title,revision:row.revision,action:button.textContent});
    line.append(info,badge,button);
    return line;
  });
  $('provider-list').replaceChildren(...lines);
  text('provider-count',count+' / '+lines.length+' 등록');
  text('provider-help',data.writable?
    '저장한 키는 서버를 다시 시작하면 적용됩니다. 등록 상태는 외부 서비스의 연결 여부와 다를 수 있습니다.':
    '이 연결에서는 상태만 볼 수 있습니다. 키를 등록하거나 교체하려면 서버 PC의 로컬 주소 또는 HTTPS로 접속해 주세요.');
  providerSnapshot=snapshot;
}
function openAction(row,provider=null){
  selected=row;
  editing=provider;
  $('admin-form').reset();text('action-error','');
  text('action-title',row?'회원 계정 삭제':'내 비밀번호 변경');
  text('action-help',row?row.name+' ('+row.email+') 계정과 로그인 권한을 삭제합니다. 열려 있는 세션이 종료되며 되돌릴 수 없습니다.':
    $('new-password').title+' 변경 후 모든 기기에서 다시 로그인합니다.');
  $('change-fields').disabled=$('change-fields').hidden=!!(row||provider);
  $('provider-fields').disabled=$('provider-fields').hidden=!provider;
  $('client-label').hidden=$('api-client').disabled=provider?.name!=='opensky';
  text('confirm-action',row?'계정 삭제':'변경 후 로그아웃');
  $('confirm-action').classList.toggle('danger',!!row);
  if(provider){
    text('action-title',provider.title+' 키 '+provider.action);
    text('action-help','기존 키는 표시하지 않습니다. 새 값은 서버를 다시 시작하면 적용됩니다.');
    text('api-label',providerInfo[provider.name][2]);
    text('confirm-action',provider.action+'하기');
  }
  $('admin-dialog').showModal();
}
async function submit(event){
  event.preventDefault();
  const row=selected,provider=editing,button=$('confirm-action');
  if(button.disabled)return;
  const fields={current:$('admin-current').value};
  const headers={'X-AeroDT-Admin':'1'};
  if(provider){
    headers['X-AeroDT-Revision']=provider.revision;
    Object.assign(fields,{provider:provider.name,value:$('api-value').value.trim()});
    if(provider.name==='opensky')fields.clientId=$('api-client').value.trim();
  }else if(row)Object.assign(fields,{email:row.email,revision:row.revision});
  else Object.assign(fields,{password:$('new-password').value,confirm:$('repeat-password').value});
  button.disabled=true;
  try{
    const r=await fetch('/api/v1/host/admin/'+(provider?'providers':row?'delete':'password'),{
      method:'POST',headers,body:new URLSearchParams(fields),redirect:'error'});
    if(r.status===401)return location.replace('/account/login');
    const result=await r.json();
    if(!r.ok){text('action-error',result.error);return;}
    $('admin-dialog').close();
    if(!row&&!provider)return location.replace('/account/login');
    message(provider?provider.title+' 설정을 저장했습니다. 서버를 다시 시작하면 적용됩니다.':'계정을 삭제했습니다.');
    await refreshAdmin();
  }catch{text('action-error','처리 결과를 확인하지 못했습니다. 목록을 새로고침해 주세요.');}
  finally{button.disabled=false;$('admin-current').value='';}
}

function clear(){
  task?.abort();accounts=[];last='';selected=null;editing=null;providerSnapshot='';
  $('provider-list').replaceChildren();
  $('member-list').replaceChildren();$('admin-dialog').close();$('admin-form').reset();
}
export async function refreshAdmin(){
  if(!view||view==='performance'||document.hidden)return;
  task?.abort();
  const request=task=new AbortController();
  try{
    const r=await fetch('/api/v1/host/admin/'+view,{cache:'no-store',signal:request.signal});
    if([401,403].includes(r.status)){clear();location.replace('/account');return;}
    if(!r.ok)throw Error();
    const data=await r.json();
    if(task!==request)return;
    if(view==='overview')overview(data);
    else if(view==='providers')providers(data);
    else{
      const key=JSON.stringify(data.accounts);
      if(key!==last){last=key;accounts=data.accounts;members();}
    }
    if($('admin-status').dataset.error==='true')message('');
    text('updated',stamp(Date.now()/1000)+' 갱신');
  }catch{if(!request.signal.aborted)message('관리 정보를 불러오지 못했습니다.',true);}
}

export function start(refresh){
  document.title='관리자 센터 · AeroDT';
  document.querySelector('header .scope').textContent='관리자 센터';
  const tabs=[...$('administration').querySelectorAll('[data-tab]')];
  function show(key){
    task?.abort();view=key;message('');
    for(const tab of tabs){
      const active=tab.dataset.tab===key;
      $(tab.dataset.tab).hidden=!active;
      tab.setAttribute('aria-pressed',String(active));
    }
    history.replaceState(null,'','#'+key);
  }
  for(const tab of tabs)tab.onclick=()=>{show(tab.dataset.tab);void refresh();};
  $('member-query').oninput=members;
  $('check-db').onclick=async()=>{
    $('check-db').disabled=true;
    text('db-result','두 DB의 무결성을 확인 중입니다.');
    try{
      const r=await fetch('/api/v1/host/admin/check',{method:'POST',headers:{'X-AeroDT-Admin':'1'}});
      if([401,403].includes(r.status))return location.replace('/account');
      if(!r.ok)throw Error();
      const data=await r.json(),status=value=>value?'정상':'확인 필요';
      text('db-result',stamp(Date.now()/1000)+' 점검 · 회원 DB '+status(data.accounts)+' · 접속·성능 DB '+status(data.performance));
    }catch{text('db-result','DB 점검을 완료하지 못했습니다.');}
    finally{$('check-db').disabled=false;}
  };
  $('change-password').onclick=()=>openAction(null);
  $('admin-form').onsubmit=submit;
  $('cancel-action').onclick=()=>$('admin-dialog').close();
  $('admin-dialog').onclose=()=>{$('admin-form').reset();selected=null;editing=null;};
  window.addEventListener('pagehide',clear);
  show(tabs.find(tab=>'#'+tab.dataset.tab===location.hash)?.dataset.tab??'overview');
}
