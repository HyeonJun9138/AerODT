// The line of the four steps of 설계 and what stands around it: which step is done, the question under the aircraft and the
// sheet of the starting shapes. It draws and asks, designer.js decides.
import {endpoint,escapeText as esc} from '../../aircraft_analysis/ui/instruments.js';
import {iconSvg} from '../../../../platform/web/shell/icons.js';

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
  {id:'shape',ko:'형상 설계',en:'Airframe design'},
  {id:'model',ko:'6자유도 모델',en:'6-DOF model'},
  {id:'control',ko:'제어기 튜닝',en:'Controller tuning'},
  {id:'check',ko:'검증 비행',en:'Verification flight'},
]);
const AFTER=Object.freeze({id:'fly',ko:'비행 시뮬레이션',en:'Flight simulation'});
export const nextOf=step=>STEPS[STEPS.findIndex(s=>s.id===step)+1]??AFTER;

// What of a design the model lattice and the flights depend on. The name, the paint and the shape of the blades only change
// its looks, the settings only its controller: the same split as on the server (NO_SHAPE and SETTINGS of
// aircraft_analysis/aerodynamics.py), so a mark says the same before and after a save.
const looks=new Set(['name','accent','skin','body_style','blade_set']);
const gains=['response','damping','velocity_gain'],settings=[...gains,'tilt_rate'];
export const gainsOf=d=>({response:d.response,damping:d.damping,velocity_gain:d.velocity_gain});
export const sameGains=(a,b)=>gains.every(key=>a?.[key]===b?.[key]);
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

// The aircraft a page was drawn for: whose it is, its shape and its gains.
export const standOf=({design,saved})=>JSON.stringify([saved?.root??null,design]);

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

// A double press is one press: where a button stood another one stands a moment later, the one of the next step. A finger
// that taps twice is not always counted by the browser, so the time counts as well.
export function pressedOnce(){
  let last=-Infinity;
  return event=>{
    const again=event.detail>1||event.timeStamp-last<300;
    if(!again)last=event.timeStamp;
    return !again;
  };
}

export class StepLine{
  constructor(document,lang,go){
    this.t=(ko,en)=>lang==='en'?en:ko;this.lang=lang;
    this.node=document.createElement('nav');
    this.node.className='fd-steps';this.node.setAttribute('aria-label',this.t('설계 단계','Design steps'));
    this.node.addEventListener('click',event=>{
      const step=event.target.closest('[data-step]')?.dataset.step;
      if(step)go(step);
    });
    // The select says the step in sight: it goes on with the page and stays where the page stays.
    this.node.addEventListener('change',event=>{const to=event.target.value;event.target.value=this.step;go(to);});
  }
  paint(step,marks){
    this.step=step;
    const said={done:this.t('완료','Done'),again:this.t('다시 필요','Needed again')};
    const name=s=>s[this.lang];
    const words=STEPS.map((s,i)=>{
      const mark=marks[s.id]??'open',now=s.id===step;
      return `<button type="button" class="fd-step" data-step="${s.id}" data-mark="${mark}"${now?' aria-current="step"':''}
        title="${name(s)}${said[mark]?', '+said[mark]:''}"><i>${mark==='done'&&!now?iconSvg('check',{size:12}):mark==='again'&&!now?iconSvg('redo',{size:12}):i+1}</i><span>${name(s)}</span></button>`;
    }).join('<b></b>');
    const html=words+`<select class="adt-select fd-jump" aria-label="${this.t('설계 단계','Design steps')}">${STEPS.map((s,i)=>
      `<option value="${s.id}"${s.id===step?' selected':''}>${i+1} ${name(s)}</option>`).join('')}</select>`;
    if(html===this.html)return;
    this.html=html;this.node.innerHTML=html;
  }
}

// The server draws the small picture of a shape when it is asked for the first time, up to half a second each and one after
// the other: opened at once after a start of the server the sheet stood there with empty places for four seconds. They are
// asked for while the first aircraft is looked at.
export async function drawShapes(window,presets,going=()=>true){
  for(const p of presets){
    if(!window.Image||!going())return;
    const picture=new window.Image();picture.src=`${endpoint}presets/${p.id}.png`;
    try{await picture.decode();}catch{}
  }
}

// The starting shapes with their pictures. One press begins a design.
export function shapeSheet(document,{presets,lang,onPick,onClose}){
  const t=(ko,en)=>lang==='en'?en:ko,node=document.createElement('section');
  const rank=p=>(p.id.startsWith('kp2a')?0:p.design.seats?1:2)*1e6-p.design.mtow_kg;
  node.className='adt-float fd-shapes';node.setAttribute('role','dialog');node.setAttribute('aria-label',t('기본 형상','Starting shapes'));
  node.innerHTML=`<header class="adt-float__head"><h2 class="adt-float__title">${t('기본 형상','Starting shapes')}</h2>
    <button type="button" class="adt-btn adt-btn--quiet adt-btn--s adt-icon-btn adt-float__close" data-shut title="${t('닫기','Close')}" aria-label="${t('닫기','Close')}">${iconSvg('close',{size:16})}</button></header>
    <div class="adt-float__body"><div class="fd-shapes__grid">${[...presets].sort((a,b)=>rank(a)-rank(b)).map(p=>`<button type="button" data-shape="${p.id}">
      <img src="${endpoint}presets/${p.id}.png" alt="" decoding="async"><b>${esc(p.design.name)}</b><span>${esc(p[lang])}</span></button>`).join('')}</div></div>`;
  node.addEventListener('click',event=>{
    const shape=event.target.closest('[data-shape]')?.dataset.shape;
    if(shape)onPick(shape);else if(event.target.closest('[data-shut]'))onClose();
  });
  node.addEventListener('keydown',event=>{if(event.key==='Escape'){event.stopPropagation();onClose();}});
  return node;
}
