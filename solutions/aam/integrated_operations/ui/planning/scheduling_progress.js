// A day is prepared by the server. Counts, elapsed time and percentage
// reflect that job only, including when its window is folded.
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';

export function readPercent(percent) {
  const value = Number(percent);
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
}

// What a stage chip says under its name: a count while it runs, its time once
// it is done, nothing while it waits.
export function stageMeta(stage) {
  const seconds = Number(stage?.seconds);
  const count = stage?.count;
  if (stage?.state === 'running') {
    const parts = [];
    if (count && Number.isFinite(count.done) && Number.isFinite(count.total)) parts.push(`${count.done}/${count.total}`);
    if (Number.isFinite(seconds)) parts.push(`${seconds.toFixed(seconds < 10 ? 1 : 0)}초`);
    return parts.join(', ');
  }
  if (stage?.state === 'done' && Number.isFinite(seconds)) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}초`;
  if (stage?.state === 'error') return '중단';
  return '';
}

export class SchedulingProgress {
  constructor({document = globalThis.document, mount = null, onCompact = () => {}, onClose = () => {}} = {}) {
    Object.assign(this, {document, mount, onCompact, onClose});
    this.root = null; this.shown = 0; this.state = 'idle';
  }
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}
  get isOpen() {return Boolean(this.root);}

  open(message = '시간표 준비 중', {applying=false,capacityOnly=false}={}) {
    this.close();
    this.shown = 0; this.state = 'running';this.compact=false;
    const el=this.el.bind(this);
    const icon=(key,size=18)=>iconNode(this.document,key,{size,className:'adt-icon'});
    const title=el('h2',{id:'sch-title',text:applying?'시간표 적용':capacityOnly?'최대 탑승 인원 계산':'스케줄링 중…'});
    this.fold=el('button',{type:'button',class:'adt-btn adt-btn--quiet sch-fold',id:'scheduling-fold',
      'aria-expanded':'true',onclick:()=>this.setCompact(!this.compact)},icon('minus'),el('span',{text:'접기'}));
    this.fold.hidden=applying;
    this.figure=el('b',{class:'sch-figure',text:'0'});
    this.message=el('p',{class:'sch-message',role:'status',text:message});
    this.note=el('p',{class:'sch-note',text:''});
    this.meter=el('div',{class:'sch-meter',role:'progressbar','aria-label':'시간표 진행률',
      'aria-valuemin':0,'aria-valuemax':100},el('span',{class:'sch-track','aria-hidden':'true'}),
      el('span',{class:'sch-plane','aria-hidden':'true'},icon('plane',18)));
    this.stages=el('ol',{class:'sch-stages','aria-label':'작업 단계'});
    this.stageNodes=new Map();
    this.reviewButton=el('button',{type:'button',class:'adt-btn adt-btn--primary',id:'scheduling-review',
      hidden:'hidden',text:'시간표 보기',onclick:()=>{
        const open=this.openReview;
        if(open){this.close();void open();}
      }});
    this.closeButton=el('button',{type:'button',class:'adt-btn sch-close',id:'scheduling-close',
      hidden:'hidden',text:'닫기',onclick:()=>{this.close();this.onClose();}});
    this.root=el('section',{class:'scheduling',id:'scheduling','data-state':'running'},
      el('div',{class:'sch-toolbar'},el('span',{class:'sch-symbol'},icon('layers',22)),title,this.fold),
      el('div',{class:'sch-progress'},el('div',{class:'sch-caption'},this.message,this.note),
        el('span',{class:'sch-percent','aria-hidden':'true'},this.figure,el('span',{text:'%'}))),
      this.meter,this.stages,
      el('div',{class:'sch-actions'},this.reviewButton,this.closeButton));
    this.shell=el('dialog',{class:'sch-dialog','aria-labelledby':'sch-title'},this.root);
    this.shell.oncancel=event=>{
      event.preventDefault();
      if(this.state==='running'){
        if(!applying)this.setCompact(true);
      }else this.closeButton.click();
    };
    this.paint(0);
    (this.mount??this.document.body)?.append(this.shell);
    this.shell.showModal?.();
    return this.root;
  }

  setCompact(compact) {
    if(!this.root||this.state!=='running'||this.compact===compact||this.fold.hidden)return;
    this.compact=compact;
    this.fold.setAttribute('aria-expanded',String(!compact));
    this.fold.replaceChildren(iconNode(this.document,compact?'forward':'minus',{size:18,className:'adt-icon'}),
      this.el('span',{text:compact?'펼치기':'접기'}));
    this.shell.close?.();
    this.shell.setAttribute('data-compact',String(compact));
    if(compact){
      this.onCompact();
      this.shell.show?.();
    }else this.shell.showModal?.();
  }

  // Keep a finished background job within reach. Do not replace the editor
  // that the operator moved to while this job was running.
  async presentReview(open) {
    if(this.state!=='done')return open();
    if(!this.compact){
      // The job completes before the timetable rows arrive. Keep one surface
      // until the result can take focus, even on a slow review download.
      const root=this.root;
      const reveal=()=>{
        if(!root || this.root!==root)return false;
        this.close();
        return true;
      };
      try{return await open(reveal);}finally{reveal();}
    }
    this.openReview=open;
    this.reviewButton.removeAttribute('hidden');this.reviewButton.hidden=false;
    this.closeButton.removeAttribute('hidden');this.closeButton.hidden=false;
  }

  paint(percent) {
    const value=readPercent(percent);
    this.meter?.style?.setProperty('--fill',value+'%');
    this.meter?.setAttribute('aria-valuenow',String(value));
    if(this.figure)this.figure.textContent=String(value);
  }

  // The stages as the server lists them: {id, label, state, seconds, count}.
  // Drawn in place, so a stage's chip keeps its identity from run start to end.
  setStages(stages) {
    if (!this.root || !this.stages || !Array.isArray(stages)) return;
    for (const stage of stages) {
      let node = this.stageNodes.get(stage.id);
      if (!node) {
        node = this.el('li', {class: 'sch-stage', 'data-stage': stage.id},
          this.el('span', {class: 'sch-stage-label', text: stage.label ?? stage.id}),
          this.el('span', {class: 'sch-stage-meta', text: ''}));
        this.stageNodes.set(stage.id, node);
        this.stages.append(node);
      }
      node.setAttribute('data-state', stage.state ?? 'pending');
      if(stage.state==='running')node.setAttribute('aria-current','step');
      else node.removeAttribute('aria-current');
      node.querySelector('.sch-stage-meta').textContent = stageMeta(stage);
    }
  }

  // A status that arrives out of order must not pull the bar backwards: a bar
  // that goes down reads as work being lost.
  set({percent, message, note} = {}) {
    if (!this.root) return null;
    const value = Math.min(this.state === 'running' ? 99 : 100, readPercent(percent));
    if (value > this.shown) {this.shown = value; this.paint(value);}
    if (message && this.message) this.message.textContent = message;
    if (note !== undefined && this.note) this.note.textContent = note ?? '';
    return this.shown;
  }

  // Full, and gone a moment later: the finished plan is what the operator
  // should be looking at, not the bar that built it.
  done(message = '비행계획 적용 완료') {
    if (!this.root) return null;
    this.state = 'done';
    this.shown = 100; this.paint(100);
    this.root.setAttribute('data-state', 'done');this.fold.hidden=true;
    if (this.message) this.message.textContent = message;
    return this.root;
  }

  // A failure stays on screen: it is the only place the reason is written.
  // It is heard once as it appears (shell/sound), unless whoever asked for
  // the job shows the same failure in a window of their own and is heard
  // there (`quiet`). Nothing else on this screen makes a sound: a stage
  // changing is seen, and the finished schedule is announced by its window.
  fail(message = '비행계획 생성 실패', note = '', {quiet = false} = {}) {
    if (!this.root) return null;
    if (!quiet) soundCue('ntf.error', {}, this.document);
    this.state = 'error';
    this.root.setAttribute('data-state', 'error');this.fold.hidden=true;
    if (this.message) this.message.textContent = message;
    if (this.note) this.note.textContent = note ?? '';
    this.closeButton?.removeAttribute('hidden');
    if (this.closeButton) this.closeButton.hidden = false;
    return this.root;
  }

  close() {
    this.shell?.close?.();this.shell?.remove();this.shell=null;
    this.compact=false;
    this.openReview=this.fold=this.reviewButton=this.meter=null;
    this.root = null; this.state = 'idle'; this.shown = 0;
    this.figure = this.message = this.note = this.closeButton = null;
    this.stages = null; this.stageNodes = null;
    return null;
  }
}

// Preview can run against a shared dashboard only after the server opts in.
//
// Two jobs go through here. Making a schedule covers the screen from the first
// request to the last stage, which now includes making the simulation ready.
// Applying one (`reviewId`) usually has nothing left to compute, and the server
// then answers the request with the applied day itself: the screen is covered
// only if there turns out to be something to wait for, and a refusal is thrown
// to the window the button was pressed in rather than shown on a second one.
export async function runScheduleJob({base,request,reviewId,getJSON,sendJSON,progress,
  wait=()=>new Promise(resolve=>setTimeout(resolve,450))}) {
  const readable=value=>Number(value??0).toLocaleString('ko-KR');
  // A schedule being applied fails in the window its button was pressed in, and
  // is heard there: the overlay, if it is up by then, only shows the reason.
  const sound={quiet:Boolean(reviewId)};
  const capacityOnly=request?.capacity_only===true;
  if(!reviewId)progress.open(capacityOnly||request?.demand?.mode==='capacity'?'기체 배치와 최대 탑승 인원 계산 중':'비행계획 준비 중',{capacityOnly});
  let started;
  try{
    if(!reviewId){
      const capabilities=await getJSON(base+'/status');
        if((capacityOnly||['window','capacity'].includes(request?.demand?.mode))&&!capabilities.capacity_supported)
          throw new Error('수송력 계산을 지원하는 서버로 다시 연결하세요.');
      if(capabilities.review_supported!==true)
        throw new Error('시간표 검토 기능을 제공하는 서버를 다시 열어 주세요.');
    }
    started=await sendJSON('POST',reviewId?`${base}/review/${encodeURIComponent(reviewId)}/apply`:base,
      reviewId?{}:{...request,review_only:true});
  }catch(error){
    if(!reviewId)progress.fail('비행계획 생성 실패',error?.data?.message ?? error?.message ?? '');
    throw error;
  }
  if(reviewId){
    if(started?.state==='error')throw Object.assign(new Error(started.error || '시간표 적용 실패'),{data:started});
    if(started?.state==='done'){
      if(!started.applied)throw new Error('적용된 비행계획 확인 실패');
      return started;
    }
    progress.open('시간표 적용 중',{applying:true});
  }
  progress.set({percent:started?.percent,message:started?.message});
  let missed=0;
  for(;;){
    await wait();
    let state=null;
    try{state=await getJSON(`${base}/status?job_id=${encodeURIComponent(started.job_id)}`);missed=0;}
    catch(error){
      if(error.status===404||error.status===409){
        progress.fail('시간표 작업을 찾지 못했습니다','생성 조건에서 새 시간표를 만들어 주세요.',sound);
        throw error;
      }
      missed+=1;
      if(missed<20){
        if(missed>=3)progress.set({message:'서버 응답을 기다리고 있습니다.',note:'연결을 다시 확인하는 중입니다.'});
        continue;
      }
      progress.fail('생성 상태 조회 실패','서버 연결 확인 필요',sound);
      throw error;
    }
    if(state.state==='error'){
      if(state.stages)progress.setStages(state.stages);
      if(reviewId)progress.close();
      else progress.fail('비행계획 생성 실패',state.error ?? '');
      throw Object.assign(new Error(state.error || (reviewId?'시간표 적용 실패':'비행계획 생성 실패')),{data:state});
    }
    progress.set({percent:state.percent,message:state.message,
      note:[state.summary&&!capacityOnly?`비행 ${readable(state.summary.flights)}편, 탑승 ${readable(state.summary.carried_passengers)}명`:'',
        Number.isFinite(state.elapsed_s)?`전체 ${Math.floor(state.elapsed_s)}초, 현재 단계 ${Math.floor(state.phase_elapsed_s ?? 0)}초`:''].filter(Boolean).join(', ')});
    progress.setStages(state.stages);
    if(state.state==='done'){
      if(capacityOnly&&state.operation==='capacity'&&state.summary?.capacity){
        progress.close();
        return state;
      }
      if(reviewId?!state.applied:!state.review_id){
        const message=reviewId?'적용된 비행계획 확인 실패':'생성한 시간표 확인 실패';
        progress.fail('운항 준비 실패',message,sound);
        throw new Error(message);
      }
      if(reviewId)progress.close();
      else progress.done(progress.compact?'시간표를 만들었습니다.':'시간표 여는 중…');
      return state;
    }
  }
}
