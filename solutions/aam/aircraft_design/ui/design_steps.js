// The four steps of 기체 설계 and what they share: which of them are done, whose aircraft a page stands for, one piece of
// work at a time. It draws nothing (designer.js does).
import {endpoint,inputs} from '../../aircraft_analysis/ui/instruments.js';

const sheetOfStyles=new URL('./design_steps.css',import.meta.url).href;
export function stepStyle(document){
  let link=document.querySelector('link[data-design-steps]');
  if(link?.sheet)return Promise.resolve();
  if(!link){
    link=document.createElement('link');link.rel='stylesheet';link.href=sheetOfStyles;link.dataset.designSteps='';
    document.head.append(link);
  }
  return new Promise(done=>{for(const name of ['load','error'])link.addEventListener(name,()=>done(),{once:true});});
}

export const STEPS=Object.freeze([
  {id:'shape',ko:'형상',en:'Shape'},
  {id:'model',ko:'비행 모델',en:'Flight model',brief:['모델','Model']},
  {id:'control',ko:'제어기',en:'Controller'},
  {id:'check',ko:'검증 비행',en:'Verification',brief:['검증','Checks']},
]);

// What of a design the model lattice and the flights depend on. The name, the paint and the shape of the blades only change
// its looks, the settings only its controller: the same split as on the server (NO_SHAPE and SETTINGS of
// aircraft_analysis/aerodynamics.py), so a mark says the same before and after a save.
const looks=new Set(['name','accent','skin','body_style','blade_set']);
const gains=['response','damping','velocity_gain'],settings=[...gains,'tilt_rate'];
export const gainsOf=d=>({response:d.response,damping:d.damping,velocity_gain:d.velocity_gain});
export const sameGains=(a,b)=>gains.every(key=>a?.[key]===b?.[key]);
export const same=(a,b)=>!!a&&!!b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(key=>a[key]===b[key]);
export function sameShape(a,b){
  if(!a||!b)return false;
  for(const key of new Set([...Object.keys(a),...Object.keys(b)]))
    if(!looks.has(key)&&!settings.includes(key)&&a[key]!==b[key])return false;
  return true;
}
// open: nothing yet. done: made with the aircraft as it stands. again: made with one that has been changed since.
export function marksOf({design,saved,studies=[],tests=[],modelSeen=false}){
  const mine=saved&&studies.filter(job=>job.root===saved.root&&job.status==='done');
  const kept=sameShape(design,saved?.design),flown=kept&&settings.every(key=>design[key]===saved.design[key]);
  const tuned=kept&&!!mine?.some(job=>job.current),checked=flown&&tests.some(row=>row.current);
  const state=(rows,good)=>!rows?.length?'open':good?'done':'again';
  return {
    shape:kept&&saved?'done':'open',
    // Whoever has tuned or flown it has had its model calculated.
    model:kept&&saved&&(modelSeen||tuned||checked)?'done':'open',
    control:state(mine,tuned),
    check:state(saved&&tests,checked),
  };
}

// The air of the design's flights: one height and one temperature for all four steps. The rest belongs to the page.
export function withAir(own,desk){
  const air=key=>({enumerable:true,get:()=>desk.options[key],set:value=>void desk.air({[key]:value})});
  return Object.defineProperties(own,{elevation:air('elevation'),temp:air('temp')});
}

// The aircraft a page was drawn for: whose it is, its shape and its gains. The name is only its name.
export const standOf=({design,saved})=>JSON.stringify([saved?.root??null,{...design,name:''}]);

// One long piece of work of a page at a time: a study, the flights of a verification. It belongs to the aircraft it was
// begun for. `mine` says no once another one is open (page.stands), and what comes late is not drawn on that one.
export async function alone(page,work){
  const {desk}=page;
  if(page.running)return;
  const run=page.running={},held=()=>page.running===run&&!desk.signal.aborted;
  const mine=()=>held()&&(desk.saved?.root??null)===page.aircraft;
  page.job=null;
  page.paint();
  try{await work(mine);}
  catch(error){if(mine()&&error.name!=='AbortError')desk.say(error.message,true);}
  finally{if(page.running===run){page.running=page.job=null;if(!desk.signal.aborted)page.paint();}}
}

// The server draws the small picture of a shape when it is asked for the first time, up to half a second each and one after
// the other. They are asked for while the first aircraft is looked at, so the window of the starting shapes opens filled.
export async function drawShapes(window,presets,going=()=>true){
  for(const p of presets){
    if(!window.Image||!going())return;
    const picture=new window.Image();picture.src=`${endpoint}presets/${p.id}.png`;
    try{await picture.decode();}catch{}
  }
}

// The names and units of the values (instruments.js), in the words of these pages.
export const terms=t=>{
  const all=inputs(t),name=(key,ko,en)=>{all[key]=[t(ko,en),...all[key].slice(1)];};
  name('velocity_gain','속도 게인','Velocity gain');name('height','목표 고도','Target height');name('diameter_m','로터 직경','Rotor diameter');
  return all;
};

// Children are exchanged only where they are others: what is in the hand (a slider, a field) keeps the hand.
export function fill(node,children){
  const next=children.filter(Boolean);
  if(next.length!==node.childNodes.length||next.some((child,i)=>node.childNodes[i]!==child))node.replaceChildren(...next);
}
