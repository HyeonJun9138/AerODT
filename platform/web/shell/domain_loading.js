// Entering a domain always passes through its loading screen for at least two seconds (the
// operator, 2026-11-19), and the time is spent preparing what that domain's pages ask for
// first: the code of every page it can open, and the data its map or globes draw from (for
// the satellite, the Earth and sky pictures every globe there shows).
//
// The screen is the domain's arrival (home_transitions.js arrivalStage): its line fills as
// the time and the work go by, and its status names what is being prepared. Work that takes
// longer than the patience does not hold the screen: it carries on behind, and what needs it
// waits for it there as it would have without this.
import {homeDomainOf} from './home_domain.js';

export const DOMAIN_LOADING_MS=2000;
export const DOMAIN_LOADING_PATIENCE_MS=8000;
const PAINT_MS=100;

export const DOMAIN_LOADING_WORDS=Object.freeze({
  ko:Object.freeze({pages:'작업 화면 불러오는 중',map:'지도 자료 준비 중',space:'지구와 별 영상 준비 중',engine:'3D 엔진 준비 중',wait:'준비 중',ready:'준비 완료'}),
  en:Object.freeze({pages:'Loading the work screens',map:'Preparing map data',space:'Preparing the Earth and sky',engine:'Preparing the 3D engine',wait:'Preparing',ready:'Ready'}),
});

// The solutions that can be opened: ready, or ready but for the link to their hardware (as
// the domain cards and home count them).
const OPENABLE=new Set(['ready','needs_link']);
// The pages a domain can open: what every ready mode of the openable solutions listed under it opens.
export function domainModes(catalog,domain){
  const opens=new Set();
  for(const solution of catalog?.solutions??[]){
    if(homeDomainOf(solution)!==domain||!OPENABLE.has(solution.state))continue;
    for(const stage of solution.stages??[])for(const item of stage.items??[])
      if(item?.state==='ready'&&typeof item.opens==='string')opens.add(item.opens);
  }
  return [...opens];
}

// What a domain's loading prepares: [{label, run}]. `modules` loads a page's code by what it
// opens (the same loaders the studios are made from, so the code is fetched once); `extras`
// holds each domain's own preparations by word key.
export function domainTasks(domain,{catalog,modules={},extras={},words=DOMAIN_LOADING_WORDS.ko}={}){
  const loaders=domainModes(catalog,domain).map(key=>modules[key]).filter(load=>typeof load==='function');
  const tasks=[];
  if(loaders.length)tasks.push({label:words.pages,run:()=>Promise.allSettled(loaders.map(load=>load()))});
  for(const [key,run] of Object.entries(extras?.[domain]??{}))
    if(typeof run==='function')tasks.push({label:words[key]??key,run});
  return tasks;
}

function shownProgress(stage){
  const value=Number.parseFloat(stage?.style?.getPropertyValue?.('--arrival-progress'));
  return Number.isFinite(value)?Math.max(0,Math.min(100,value))/100:0;
}

// Runs every task at once and holds until all are done and `minimumMs` has passed since
// `since` (the press that entered the domain), or until the patience runs out. Resolves
// {complete, elapsed}. The line never goes back: it fills on from where the stage shows it.
export function holdDomainLoading({stage,tasks=[],since,minimumMs=DOMAIN_LOADING_MS,patienceMs=DOMAIN_LOADING_PATIENCE_MS,
  words=DOMAIN_LOADING_WORDS.ko,now=()=>Date.now(),setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),
  clearTimer=id=>globalThis.clearTimeout(id)}={}){
  const started=Number.isFinite(since)?since:now(),floor=shownProgress(stage),total=tasks.length,pending=new Set(tasks);
  const status=stage?.querySelector?.('.domain-arrival__status');
  // The decorative arrival becomes a live status only once a preparation owns it.
  stage?.removeAttribute?.('aria-hidden');
  status?.setAttribute?.('role','status');
  status?.setAttribute?.('aria-atomic','true');
  // The status names the work in hand; once it is all done it keeps the last of it until the
  // screen gives way, and only then says it is ready, so the words never run ahead of the line.
  const paint=(fraction,final=false)=>{
    stage?.style?.setProperty?.('--arrival-progress',`${Math.round((floor+(1-floor)*fraction)*1000)/10}%`);
    const next=pending.values().next().value;
    const text=next?next.label:final?words.ready:(status?.textContent||words.wait);
    if(status&&status.textContent!==text)status.textContent=text;
  };
  const progress=()=>Math.min(minimumMs>0?Math.min(1,(now()-started)/minimumMs):1,total?(total-pending.size)/total:1);
  for(const task of tasks)Promise.resolve().then(()=>task.run()).catch(()=>{}).finally(()=>pending.delete(task));
  return new Promise(resolve=>{
    let timer=null;
    const view=stage?.ownerDocument?.defaultView;
    const cancel=()=>{if(timer!==null)clearTimer(timer);};
    const tick=()=>{
      timer=null;
      const elapsed=now()-started,done=pending.size===0;
      if((done&&elapsed>=minimumMs)||elapsed>=Math.max(minimumMs,patienceMs)){
        view?.removeEventListener?.('pagehide',cancel);
        paint(done?1:progress(),true);resolve({complete:done,elapsed});return;
      }
      paint(progress());
      timer=setTimer(tick,PAINT_MS);
    };
    // Nothing should hold a page that is going away.
    view?.addEventListener?.('pagehide',cancel,{once:true});
    tick();
  });
}
