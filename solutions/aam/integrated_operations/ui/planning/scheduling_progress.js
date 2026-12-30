// A timetable is made by the server, in a while: how far it is, for the page that shows it (day_page.js), and the job itself.
import {buildElement, updateReadout} from '../../../../../platform/web/dom_builder.js';

export function readPercent(percent) {
  const value = Number(percent);
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
}

// What the server is at, in the words of the page.
const WORDS = [[/^항로를 계산하는 중입니다\.?\s*/, '항로 계산 '], [/^수송력 시험 (\d+)차, 시간대 /, '최대 승객 계산 $1차, '], [/^목표 인원 배정, 시간대 /, '승객 배정 '], [/^비행 경로를 준비하고 있습니다\.?/, '비행 경로 계산']];
export const progressWords = message => WORDS.reduce((text, [from, to]) => text.replace(from, to), String(message ?? '')).trim();

// The one place that is told of a job: {percent, message, state: idle | running | done | error}. onChange(): it moved.
export class SchedulingProgress {
  constructor({onChange = () => {}} = {}) {this.onChange = onChange; this.close();}
  open(message = '시간표 준비 중') {Object.assign(this, {state: 'running', percent: 0, message}); this.onChange();}
  // An answer that arrives out of order never pulls the bar back.
  set({percent, message} = {}) {
    if (this.state !== 'running') return;
    this.percent = Math.max(this.percent, Math.min(99, readPercent(percent))); if (message) this.message = progressWords(message);
    this.onChange();
  }
  setStages(stages) {this.stages = Array.isArray(stages) ? stages : [];}
  done(message = '시간표 생성 완료') {Object.assign(this, {state: 'done', percent: 100, message}); this.onChange();}
  fail(message = '시간표 생성 실패') {Object.assign(this, {state: 'error', message}); this.onChange();}
  close() {Object.assign(this, {state: 'idle', percent: 0, message: '', stages: []}); this.onChange();}
}
// The bar of it: its name, what is being done, the share.
export function progressCard(document, title) {
  const share = buildElement(document, 'b'), message = buildElement(document, 'span'), bar = buildElement(document, 'i');
  const track = buildElement(document, 'div', {class: 'day-making__track', role: 'progressbar', 'aria-label': title, 'aria-valuemin': 0, 'aria-valuemax': 100}, bar);
  const root = buildElement(document, 'div', {class: 'day-making', role: 'status'}, buildElement(document, 'div', {class: 'day-making__head'}, buildElement(document, 'strong', {text: title}), share), track, message);
  return {root, paint(progress) {
    updateReadout(share, progress.percent + '%'); updateReadout(message, progress.message); bar.style.transform = `scaleX(${progress.percent / 100})`; track.setAttribute('aria-valuenow', String(progress.percent));
  }};
}

// Two jobs go through here, both answered with a job to ask about: making a timetable, and putting one on the decks
// (`reviewId`), which mostly has nothing left to compute and is then answered with the applied day itself.
export async function runScheduleJob({base,request,reviewId,getJSON,sendJSON,progress,
  wait=()=>new Promise(resolve=>setTimeout(resolve,450))}) {
  if(!reviewId)progress.open('시간표 준비 중');
  let started;
  try{
    if(!reviewId){
      const capabilities=await getJSON(base+'/status');
      if(['window','capacity'].includes(request?.demand?.mode)&&!capabilities.capacity_supported)throw new Error('수송력 계산을 지원하지 않는 서버');
      if(capabilities.review_supported!==true)throw new Error('시간표 생성을 지원하지 않는 서버');
    }
    started=await sendJSON('POST',reviewId?`${base}/review/${encodeURIComponent(reviewId)}/apply`:base,
      reviewId?{}:{...request,review_only:true});
  }catch(error){
    if(!reviewId)progress.fail(error?.data?.message ?? error?.message);
    throw error;
  }
  if(reviewId){
    if(started?.state==='error')throw Object.assign(new Error(started.error || '시간표 적용 실패'),{data:started});
    if(started?.state==='done'){
      if(!started.applied)throw new Error('적용된 시간표 확인 실패');
      return started;
    }
    progress.open('운항 준비 중');
  }
  progress.set({percent:started?.percent,message:started?.message});
  let missed=0;
  for(;;){
    await wait();
    let state=null;
    try{state=await getJSON(`${base}/status?job_id=${encodeURIComponent(started.job_id)}`);missed=0;}
    catch(error){
      if(error.status===404||error.status===409){
        progress.fail('시간표 작업 없음, 다시 생성 필요');
        throw Object.assign(new Error('시간표 작업 없음, 다시 생성 필요'),{status:error.status});
      }
      missed+=1;
      if(missed<20){
        if(missed>=3)progress.set({message:'서버 응답 대기 중'});
        continue;
      }
      progress.fail('서버 연결 확인 필요');
      throw error;
    }
    if(state.state==='error'){
      if(reviewId)progress.close();
      else progress.fail(state.error||'시간표 생성 실패');
      throw Object.assign(new Error(state.error || (reviewId?'시간표 적용 실패':'시간표 생성 실패')),{data:state});
    }
    progress.set({percent:state.percent,message:state.message});
    progress.setStages(state.stages);
    if(state.state==='done'){
      if(reviewId?!state.applied:!state.review_id){
        const message=reviewId?'적용된 시간표 확인 실패':'생성한 시간표 확인 실패';
        progress.fail(message);
        throw new Error(message);
      }
      if(reviewId)progress.close();
      else progress.done();
      return state;
    }
  }
}
