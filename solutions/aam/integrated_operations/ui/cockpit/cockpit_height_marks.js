// The marks of the primary flight display that say what to do about the height; cockpit_vertical.js has the reasoning. Beside
// the altitude tape how far the aircraft is off the plan, on the vertical speed scale the climb that is wanted, over the
// horizon the bar the nose is held on or, while the rotors carry the aircraft, the mark that says more or less lever, and
// the height over the ground with the ground itself at the foot of the tape.
import {buildSvg as svg,updateAttribute as attr,updateReadout as write} from '../../../../../platform/web/dom_builder.js';
import {unitSet,vsiFraction} from '../../../../../platform/web/flight_instruments.js';
import {fix} from './cockpit_tape.js';
import {VERTICAL} from './cockpit_vertical.js';

const finite=Number.isFinite,HALF=60,PLAN_X=447,LEVER_X=171;
const show=(node,on)=>attr(node,'visibility',on?'visible':'hidden');
const within=(value,most)=>Math.max(-most,Math.min(most,value));

// `frame` is the drawing's own geometry (PFD, cockpit_instruments.js). Returns the parts in the order they are laid on.
export function buildHeightMarks(p,{cx,cy,split,altitude,vsi}){
  const s=(tag,props,...children)=>svg(p.document,tag,props,...children),marks=p.heightMarks={};
  const scale=(x,...more)=>s('g',{visibility:'hidden'},s('path',{class:'pfd-height-rule',d:`M${x-10} ${cy}h20`}),
    ...[-HALF,-HALF/2,HALF/2,HALF].map(y=>s('circle',{class:'pfd-cdi-dot',cx:x,cy:cy+y,r:3})),...more);
  marks.planMark=s('path',{class:'pfd-height-mark',d:`M${PLAN_X} ${cy-9}l8 9l-8 9l-8 -9z`});
  marks.plan=scale(PLAN_X,marks.planMark);
  marks.leverMark=s('path',{class:'pfd-height-mark',d:`M${LEVER_X-11} ${cy-6}h22v12h-22z`});
  marks.lever=scale(LEVER_X,marks.leverMark,s('text',{class:'pfd-height-name',x:LEVER_X,y:cy+HALF+22,'text-anchor':'middle',text:'THR'}));
  marks.bar=s('path',{class:'pfd-height-bar',d:`M${cx-48} ${cy}h96`,visibility:'hidden'});
  marks.wanted=s('path',{class:'pfd-height-wanted',d:`M${vsi.x} ${cy-11}l22 11l-22 11z`,visibility:'hidden'});
  marks.radioText=s('text',{class:'pfd-height-radio',x:cx,y:split-12,'text-anchor':'middle',text:''});
  marks.radio=s('g',{class:'pfd-height-over',visibility:'hidden'},s('rect',{x:cx-56,y:split-33,width:112,height:28,rx:3}),marks.radioText);
  // The ground slides with the tape: it stands on it at its own height.
  marks.ground=s('path',{class:'pfd-height-ground',visibility:'hidden'});
  p.altTicks.append(marks.ground);
  marks.right=altitude.x+altitude.width;
  return [marks.plan,marks.lever,marks.bar,marks.wanted,marks.radio];
}

// guide: verticalGuidance; cue: heightCue; height_m over the ground; below: under the decision height. Any of them may be missing.
export function paintHeightMarks(p,{cy,k},{guide=null,cue=null,altitude=null,height_m=null,below=false}={}){
  const marks=p.heightMarks,set=unitSet(p.units);
  // As in any cockpit: a climb has no path beside it, only the height it goes to.
  const beside=Boolean(guide)&&!guide.still&&guide.kind!=='climb';
  show(marks.plan,beside);
  if(beside)attr(marks.planMark,'transform',`translate(0 ${fix(within(guide.off_m/VERTICAL.scale_m[guide.near?'near':'way'],1.1)*HALF)})`);
  const lever=cue?.axis==='lever',nose=cue?.axis==='nose';
  show(marks.lever,lever);
  if(lever)attr(marks.leverMark,'transform',`translate(0 ${fix(-cue.share*HALF)})`);
  show(marks.bar,nose);
  if(nose)attr(marks.bar,'transform',`translate(0 ${fix(-cue.degrees*k)})`);
  const wanted=cue&&guide?vsiFraction(guide.rate_mps*set.vertical.per_mps,set.vertical.full):null;
  show(marks.wanted,wanted!==null);
  if(wanted!==null)attr(marks.wanted,'transform',`translate(0 ${fix(-wanted*96)})`);
  const over=finite(height_m);
  show(marks.radio,over);
  if(over){
    const value=height_m*set.altitude.per_m,step=value<100?1:value<1000?5:10;
    write(marks.radioText,`RA ${Math.round(value/step)*step}`);
    attr(marks.radio,'data-below',String(Boolean(below)));
  }
  const ground=over&&finite(altitude)?(altitude-height_m)*set.altitude.per_m:null;
  show(marks.ground,ground!==null);
  if(ground!==null)attr(marks.ground,'d',`M${marks.right} ${fix(-ground*set.altitude.px)}v900h-14v-900z`);
}

const long=value=>value>=975?`${(value/1000).toFixed(1)} km`:`${Math.round(value/50)*50} m`;
// What to do now, in one line: back to the plan where the aircraft is off it, else what the plan does here or does next.
export function heightWords(guide,{airborne=true,units}={}){
  if(!guide)return '';
  const set=unitSet(units).altitude,high=m=>`${Math.round(m*set.per_m).toLocaleString('en-US')} ${set.label.toLowerCase()}`;
  const {kind,still,off_m,goal_m,next,near}=guide;
  if(!airborne)return next?.kind==='climb'?`이륙, ${high(next.goal_m)}까지`:'';
  if(still)return kind==='climb'?`수직 상승, ${high(goal_m)}까지`:'수직 하강, 착륙';
  if(Math.abs(off_m)>VERTICAL.scale_m[near?'near':'way']*.4)return `${high(Math.abs(off_m))} ${off_m>0?'높음, 하강':kind==='descend'?'낮음, 고도 유지':'낮음, 상승'}`;
  if(kind!=='level')return `${kind==='climb'?'상승':'하강'}, ${high(goal_m)}까지`;
  return next&&next.distance_m<5000?`${long(next.distance_m)} 뒤 ${next.kind==='climb'?'상승':'하강'}`:`${high(goal_m)} 유지`;
}
