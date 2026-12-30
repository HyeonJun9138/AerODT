// A page of 설계 or of 연구실 opened by its address runs on the studio renderer alone, without the map and the home:
// also on a device with no map provider or no free WebGL context for a second scene. The first step out of it, back or
// to another part, loads the program.
import {lonePage,openProgram,pageLoading} from '../../../../platform/web/shell/lone_page.js';
import {startWorkspace} from '../../../../platform/web/shell/simulation_workspace.js';
import {DOMAIN_LOADING_WORDS} from '../../../../platform/web/shell/domain_loading.js';
import {readHomeLanguage} from '../../../../platform/web/shell/home_language.js';
import {parseRoute,writeRoute} from '../../../../platform/web/shell/route.js';
import {roomFor,showRoom} from '../../../../platform/web/shell/design_rooms.js';
import {requestResearch} from '../../../../platform/web/shell/research_access.js';

const route=parseRoute(location.hash),designing=route.solution==='flight_design';
const english=readHomeLanguage()==='en';
const loading=pageLoading(document),{cover}=loading;
const leave=()=>openProgram('#/home');
// Let the browser paint the still once before starting the stroke timeline.
// A cold browser can spend a whole animation setting up its first frame.
const drawing=designing&&document.getElementById('kp2-drafting')?.content;
if(cover&&drawing)requestAnimationFrame(()=>requestAnimationFrame(()=>{
  if(cover.isConnected)cover.querySelector('.domain-arrival__art').after(drawing.cloneNode(true));
}));
const words=DOMAIN_LOADING_WORDS[english?'en':'ko'];
loading.advance(25,words.pages);
// The page is up and may now wait for the number: the notice of a slow connection (index.html) is not for this.
// 연구실 stays behind its number at its own address too. Refused, home is the page before.
if(!designing)loading.root.dataset.awaitingInput='true';
if(designing||await requestResearch(document,english?'en':'ko'))await open();
else leave();

async function open(){
  delete loading.root.dataset.awaitingInput;
  await startWorkspace(window);
  loading.advance(50,words.pages);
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
  const shell=lonePage({
    document,window,solutions,
    pages:{flight_lab:make(FlightLab),...(Designer?{flight_design:make(Designer)}:{})},
    onSelect:(solution,item)=>writeRoute({view:'workspace',domain:solution.domain,solution:solution.id,item:item.id}),
  });
  loading.advance(75,words.engine);
  shell.root.inert=true;
  const studio=await shell.open(solution,room.item,{covered:true});
  if(!studio){loading.close(shell);return;}
  loading.advance(90,words.view);
  await showRoom(studio,room);
  // An address of before says the new one from here on.
  writeRoute({view:'workspace',domain:'uam',solution:solution.id,item:item.id});
  const trace=designing&&cover?.querySelector('.kp2-drafting')?.getAnimations?.().find(a=>a.animationName==='kp2-ink');
  loading.advance(100,words.ready);
  if(trace&&trace.playState==='running'&&!document.hidden){
    // A paused timeline must never block access to a ready studio.
    const remaining=trace.effect.getComputedTiming().endTime-trace.currentTime;
    await Promise.race([trace.finished.catch(()=>{}),new Promise(done=>setTimeout(done,remaining))]);
  }
  loading.close(shell);
}
