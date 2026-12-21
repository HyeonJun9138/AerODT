// A bookmarked design can run on the studio renderer alone, even on a device
// with no map provider or no free WebGL context for a second scene.
import {StudioShell} from '../../../../platform/web/shell/studio_shell.js';
import {startWorkspace} from '../../../../platform/web/shell/simulation_workspace.js';
import {FlightLab} from './studio.js';
import {DOMAIN_LOADING_WORDS} from '../../../../platform/web/shell/domain_loading.js';
import {readHomeLanguage} from '../../../../platform/web/shell/home_language.js';

const cover=document.querySelector('.domain-arrival[data-arrival-page]:is([data-domain="flight_lab"],[data-domain="flight_design"])');
const designing=location.hash.includes('flight_design');
// Let the browser paint the still once before starting the stroke timeline.
// A cold browser can spend a whole animation setting up its first frame.
const drawing=designing&&document.getElementById('kp2-drafting')?.content;
if(cover&&drawing)requestAnimationFrame(()=>requestAnimationFrame(()=>{
  if(cover.isConnected)cover.querySelector('.domain-arrival__art').after(drawing.cloneNode(true));
}));
const status=cover?.querySelector('.domain-arrival__status');
const words=DOMAIN_LOADING_WORDS[readHomeLanguage()];
if(status){cover.removeAttribute('aria-hidden');status.setAttribute('role','status');status.textContent=words.pages;}
cover?.style.setProperty('--arrival-progress','25%');
await startWorkspace(window);
cover?.style.setProperty('--arrival-progress','50%');
const response=await fetch('/api/v1/solutions');
if(!response.ok)throw Error('비행체 분석 목록 읽기 실패');
const {solutions}=await response.json();
const solution=solutions.find(s=>s.domain==='uam'&&s.id==='flight_lab'&&s.state==='ready');
const item=solution?.stages.flatMap(stage=>stage.items).find(i=>i.opens==='flight_lab'&&i.state==='ready');
if(!item)throw Error('비행체 분석 모듈 없음');
const Page=designing?(await import('../../aircraft_design/ui/designer.js')).FlightDesigner:FlightLab;
const shell=new StudioShell({
  document,root:document.getElementById('studio-shell'),
  pages:{flight_lab:host=>new Page({document,window,host,language:shell.language}).start()},
  onBack(){
    history.replaceState(null,'','#/aam');
    location.reload();
  }
});
window.addEventListener('pagehide',()=>shell.destroy(),{once:true});
const loading=document.getElementById('loading');
if(status)status.textContent=words.engine;
cover?.style.setProperty('--arrival-progress','75%');
shell.root.inert=true;
await shell.open(solution,item,{backLabel:'AAM',backTitle:'Advanced Air Mobility',covered:true});
if(designing){
  document.querySelector('[data-studio-title]').textContent=shell.language==='en'?'Aircraft Design':'비행체 설계';
  const trace=cover?.querySelector('.kp2-drafting')?.getAnimations?.().find(a=>a.animationName==='kp2-ink');
  if(trace&&trace.playState==='running'&&!document.hidden){
    cover.style.setProperty('--arrival-progress','100%');
    if(status)status.textContent=words.ready;
    // A paused timeline must never block access to a ready studio.
    const remaining=trace.effect.getComputedTiming().endTime-trace.currentTime;
    await Promise.race([trace.finished.catch(()=>{}),new Promise(done=>setTimeout(done,remaining))]);
  }
}
loading.hidden=true;
loading.dataset.phase='ready';
cover?.remove();
shell.root.inert=false;
shell.focusPage();
