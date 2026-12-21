import {btn,escapeText as esc,hint,line,num,stages} from './instruments.js';

function duration(sec,t){
  return sec>=60?Math.floor(sec/60)+t('분 ','m ')+Math.round(sec%60)+t('초','s'):Math.ceil(sec)+t('초','s');
}
const active=j=>j.status==='queued'||j.status==='running';
const belongs=(j,v)=>j.aircraft===v.saved?.id&&!v.unsaved;

export function queueCard(v){
  const {queue:q,t}=v;
  if(!q)return hint(v.queueError??t('서버 확인 중','Checking the server'));
  const names={...stages(t),pilot:t('조종 연습','Pilot input')};
  const ready=q.servers.some(s=>s.online);
  const running=q.jobs.find(j=>active(j)&&belongs(j,v));
  const start=v.unsaved?t('저장하고 정밀 튜닝','Save and tune'):t('정밀 튜닝 요청','Run full tuning');
  const servers=q.servers.map(s=>line(esc(s.name),
    (!s.online?t('오프라인','Offline'):s.running?t('계산 중','Working'):t('사용 가능','Online'))+
    ' · '+t('대기 ','Queue ')+q.queued)).join('');
  const notice=v.book.shared?t('개발자 공유 보관함에 결과가 남습니다.','Results appear in the shared developer shelf.'):
    t('창을 닫아도 계속됩니다. 완료 시 여기에 결과가 남고 메일이 연결된 계정으로 요약을 보냅니다.',
      'The server keeps working after you leave. Results appear here with an email summary when mail is available.');
  const jobs=q.jobs.slice().sort((a,b)=>Number(active(b))-Number(active(a))||Number(belongs(b,v))-Number(belongs(a,v)));
  const visible=jobs.filter(active).length+1;
  function row(job){
    const p=job.progress;
    const archived=!v.book.designs.some(d=>d.id===job.aircraft);
    const mail={sent:t('메일 발송','Email sent'),failed:t('메일 발송 실패','Mail failed'),unavailable:t('메일 미연결','No mail')};
    const status=job.status==='queued'?t('대기 순번 ','Queue #')+job.position:
      job.status==='running'?(p.holdout?t('별도 검증','Validation'):t('탐색','Search'))+' · '+(names[p.case]??'')+' '+(p.completed??0)+' / '+q.runs:
      job.status==='failed'?t('계산 실패','Failed'):t('완료','Complete')+(mail[job.mail]?' · '+mail[job.mail]:'');
    return `<section class="fl-job">${line(esc(job.name)+' · R'+job.revision,status)}
      ${active(job)?'<progress value="'+(p.completed||0)+'" max="'+q.runs+'"></progress><small>'+t('완료까지 약 ','About ')+duration(job.eta,t)+'</small>':
      job.status==='done'?btn('report:'+job.id,archived?t('이전 결과 보기','View history'):belongs(job,v)?t('결과 확인','Review'):t('기체와 결과 열기','Open aircraft and results'),'chart','fl-wide')+
        '<small>'+new Date(job.touched*1000).toLocaleString(v.lang)+'</small>':''}</section>`;
  }
  return servers+(running?'':btn('qualify',start,'sliders','fl-wide fl-accent',ready&&v.book.can_save?'':'disabled')+
    hint(t('대기 포함 약 ','Est. incl. queue ')+duration(q.estimate+q.wait,t)+' · '+q.runs+t('회 비행',' flights')))+
    jobs.slice(0,visible).map(row).join('')+hint(notice)+(jobs.length>visible?'<details data-fold="other"><summary>'+
      t('다른 요청','More requests')+' · '+(jobs.length-visible)+'</summary>'+jobs.slice(visible).map(row).join('')+'</details>':'');
}

export function validationTable(v,report){
  const {t}=v;
  if(!report.checks)return '';
  const titles={...stages(t),pilot:t('조종 연습','Pilot input')};
  const labels=[t('기준','Reference'),t('기준','Reference'),t('기준','Reference'),t('기준','Reference'),
    t('정방향','Normal'),t('우측풍','Right wind'),t('고온','Hot'),t('하강풍','Downdraft'),t('맞바람','Headwind'),
    t('측풍 선회','Crosswind'),t('반대 선회','Reverse turn'),t('사풍','Oblique'),t('저온','Cold'),t('고지대','High field'),t('측풍','Crosswind')];
  return '<details class="fl-fold" open><summary>'+t('조건별 판정','Qualification')+' · '+
    report.checks.filter(c=>c.passed).length+' / '+report.checks.length+'</summary>'+
    report.checks.map((c,i)=>(i===report.search_count?'<h3>'+t('별도 검증','Holdout flights')+'</h3>':'')+
      line(titles[c.case]+' · '+labels[i],c.passed?t('통과','Pass'):esc(c.reason??'–'))+
      (c.case==='pilot'?hint(t('정지 잔류속도 ','Residual speed ')+num(c.stop_mps,2)+' m/s · '+
        t('고도 오차 ','Height RMS ')+num(c.height_rms_m,2)+' m'):'')).join('')+'</details>';
}

export function paintQueue(v){
  const node=v.query('.fl-server');
  if(!node||node.contains(v.document.activeElement)&&v.document.activeElement.closest('button:active'))return;
  const content=queueCard(v);
  if(v.lastQueueNode===node&&v.lastQueueContent===content)return;
  v.lastQueueNode=node;v.lastQueueContent=content;
  const opened=!!node.querySelector('details[open]');
  node.innerHTML=content;
  if(opened&&node.querySelector('details'))node.querySelector('details').open=true;
}

export async function pollQueue(v,request){
  clearTimeout(v.queueTimer);
  if(v.suspended||!v.alive||v.document.hidden||!v.book?.can_save||v.designRoom)return;
  const token=v.pollToken=(v.pollToken??0)+1;
  try{
    const q=await request('controllers',null,v.events.signal);
    if(!v.alive||token!==v.pollToken)return;
    for(const job of q.jobs){
      if(!active(job)&&v.queue?.jobs.some(j=>j.id===job.id&&active(j)))
        v.notify(job.name+' · '+(job.status==='done'?v.t('정밀 튜닝 완료','Tuning complete'):v.t('계산 실패','Study failed')));
    }
    v.queue=q;paintQueue(v);
    const tab=v.query('.fl-tabs [data-do="tab:control"]');
    if(tab)tab.toggleAttribute('data-complete',q.jobs.some(j=>j.status==='done'&&j.touched*1000>v.enteredAt));
  }catch(e){
    if(!v.alive||token!==v.pollToken)return;
    v.queueError=v.t('정밀 튜닝 서버에 연결할 수 없습니다.','Controller server unavailable.');
    v.queue=null;paintQueue(v);
  }
  if(v.alive&&!v.suspended&&!v.document.hidden&&(v.tab==='control'||v.queue?.jobs.some(active)))
    v.queueTimer=setTimeout(()=>pollQueue(v,request),v.tab==='control'?2800:9000);
}
