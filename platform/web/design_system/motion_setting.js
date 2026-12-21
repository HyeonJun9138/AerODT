// The one row of "이 PC 화면 설정" that says how much the screen moves, and the call
// that puts the choice in force before the application starts. The rule itself lives
// in motion.js; this is only the three buttons and where they are mounted.
import {buildElement} from '../dom_builder.js';
import {DEFAULT_MOTION,MOTION_CHOICES,installMotion} from './motion.js';

const LABEL='움직임';
// What the choice does, in a line. Under `system` the line says what the system asked for,
// because that is the answer to "why does nothing move".
function noteFor(motion){
  if(motion.value==='full')return '화면 전환과 로딩 표시 항상 재생';
  if(motion.value==='reduced')return '화면 전환 생략';
  return motion.systemReduced?'이 PC가 움직임 줄이기를 알리는 중, 화면 전환 생략':'이 PC 설정대로 재생';
}

export function motionSetting({document,motion}={}){
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  const ids=Object.keys(MOTION_CHOICES);
  let changed=false;
  const choose=id=>{
    if(!motion.set(id))return false;
    changed=true;paint();
    return true;
  };
  // Left and right walk the group the way a radio group is walked.
  const step=event=>{
    const move={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[event.key];
    if(!move)return;
    const next=ids[(ids.indexOf(motion.value)+move+ids.length)%ids.length];
    event.preventDefault?.();
    if(choose(next))buttons.find(button=>button.getAttribute('data-choice')===next)?.focus?.();
  };
  const buttons=ids.map(id=>el('button',{type:'button',role:'radio','data-choice':id,text:MOTION_CHOICES[id].label,
    onclick:()=>choose(id),onkeydown:step}));
  // What the choice does is said on hover over the row, not as a line under it.
  const line=el('div',{class:'scene-row'},el('span',{class:'scene-row-label',text:LABEL}),
    el('div',{class:'scene-choices',role:'radiogroup','aria-label':'화면 움직임'},...buttons));
  const row=el('div',{class:'motion-setting'},line);
  function paint(){
    for(const button of buttons){
      const chosen=button.getAttribute('data-choice')===motion.value;
      button.setAttribute('aria-checked',String(chosen));
      button.setAttribute('tabindex',chosen?'0':'-1');
    }
    // Styles follow at once; a few screens read the answer once when the page starts.
    line.setAttribute('title',noteFor(motion)+(changed?', 일부 화면은 새로고침 뒤 적용':''));
  }
  paint();
  return {row,paint,get value(){return motion.value;}};
}

// Called by the page before the application is loaded, so the first screen the
// application draws already moves the way that was chosen.
export function installScreenMotion(document=globalThis.document,{storage}={}){
  const motion=installMotion({window:document?.defaultView??globalThis.window,document,storage});
  const section=document?.getElementById?.('motion-settings');
  if(section&&!section.querySelector?.('.motion-setting'))section.append(motionSetting({document,motion}).row);
  return motion;
}
export {DEFAULT_MOTION};
