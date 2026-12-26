// A page of 설계 or of 연구실 opened by its address runs on the studio renderer alone, without the map and the home:
// also on a device with no map provider or no free WebGL context for a second scene. The first step out of it, back or
// to another part, loads the program.
import {StudioShell} from '../../../../platform/web/shell/studio_shell.js';
import {startWorkspace} from '../../../../platform/web/shell/simulation_workspace.js';
import {DOMAIN_LOADING_WORDS} from '../../../../platform/web/shell/domain_loading.js';
import {readHomeLanguage} from '../../../../platform/web/shell/home_language.js';
import {parseRoute,writeRoute} from '../../../../platform/web/shell/route.js';
import {roomFor,showRoom} from '../../../../platform/web/shell/design_rooms.js';
import {carryResearch,requestResearch} from '../../../../platform/web/shell/research_access.js';
import {taskBack} from '../../../../platform/web/domains/workspace_tasks.js';

const route=parseRoute(location.hash),designing=route.solution==='flight_design';
const english=readHomeLanguage()==='en';
const cover=document.querySelector('.domain-arrival[data-arrival-page]:is([data-domain="flight_lab"],[data-domain="flight_design"])');
const loading=document.getElementById('loading');
const leave=()=>{history.replaceState(null,'','#/aam');location.reload();};
// The way back of a room of 연구실 is the list of 연구실, as when it was opened there.
const leaveRoom=()=>{if(designing)return leave();carryResearch(history,'#/aam');location.reload();};
// Let the browser paint the still once before starting the stroke timeline.
// A cold browser can spend a whole animation setting up its first frame.
const drawing=designing&&document.getElementById('kp2-drafting')?.content;
if(cover&&drawing)requestAnimationFrame(()=>requestAnimationFrame(()=>{
  if(cover.isConnected)cover.querySelector('.domain-arrival__art').after(drawing.cloneNode(true));
}));
const status=cover?.querySelector('.domain-arrival__status');
const words=DOMAIN_LOADING_WORDS[english?'en':'ko'];
if(status){cover.removeAttribute('aria-hidden');status.setAttribute('role','status');status.textContent=words.pages;}
cover?.style.setProperty('--arrival-progress','25%');
// The page is up and may now wait for the number: the notice of a slow connection (index.html) is not for this.
document.getElementById('loading-progress')?.setAttribute('aria-valuenow','25');
// 연구실 stays behind its number at its own address too. Refused, the three cards of AAM are the page before.
if(designing||await requestResearch(document,english?'en':'ko'))await open();
else leave();

async function open(){
  await startWorkspace(window);
  cover?.style.setProperty('--arrival-progress','50%');
  const response=await fetch('/api/v1/solutions');
  if(!response.ok)throw Error('솔루션 목록 읽기 실패');
  const {solutions}=await response.json();
  const solution=solutions.find(s=>s.domain==='uam'&&s.id===route.solution&&s.state==='ready');
  const item=solution?.stages.flatMap(stage=>stage.items).find(i=>i.id===(route.item??solution.default_mode)&&i.state==='ready');
  if(!item)throw Error('비행체 설계 모듈 없음');
  const Designer=designing?(await import('../../aircraft_design/ui/designer.js')).FlightDesigner:null;
  const {FlightLab}=await import('./studio.js');
  const room=roomFor(item,Designer);
  const make=Page=>host=>new Page({document,window,host,language:shell.language}).start();
  const shell=new StudioShell({
    document,root:document.getElementById('studio-shell'),
    pages:{flight_lab:make(FlightLab),...(Designer?{flight_design:make(Designer)}:{})},
    onSelect:(solution,item)=>writeRoute({view:'workspace',domain:solution.domain,solution:solution.id,item:item.id}),
  });
  window.addEventListener('pagehide',()=>shell.destroy(),{once:true});
  if(status)status.textContent=words.engine;
  cover?.style.setProperty('--arrival-progress','75%');
  shell.root.inert=true;
  const back=taskBack(shell.language,solution,item);
  const studio=await shell.open(solution,room.item,{covered:true,returnTo:leaveRoom,backLabel:back.label,backTitle:back.title});
  await showRoom(studio,room);
  // An address of before says the new one from here on.
  writeRoute({view:'workspace',domain:'uam',solution:solution.id,item:item.id});
  const trace=designing&&cover?.querySelector('.kp2-drafting')?.getAnimations?.().find(a=>a.animationName==='kp2-ink');
  if(trace&&trace.playState==='running'&&!document.hidden){
    cover.style.setProperty('--arrival-progress','100%');
    if(status)status.textContent=words.ready;
    // A paused timeline must never block access to a ready studio.
    const remaining=trace.effect.getComputedTiming().endTime-trace.currentTime;
    await Promise.race([trace.finished.catch(()=>{}),new Promise(done=>setTimeout(done,remaining))]);
  }
  loading.hidden=true;
  loading.dataset.phase='ready';
  cover?.remove();
  shell.root.inert=false;
  shell.focusPage();
}
