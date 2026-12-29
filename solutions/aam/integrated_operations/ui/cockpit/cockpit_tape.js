// The moving tapes of the primary flight display, and the readouts in front of them whose digits roll like the wheels of a
// counter: the last wheel shows where between two numbers the value stands, so a change is seen as a movement and not as a
// flicker of digits, and every digit keeps its place whatever the number is.
import {buildSvg as svg,updateAttribute as attr} from '../../../../../platform/web/dom_builder.js';
import {tapeMarks} from '../../../../../platform/web/flight_instruments.js';

const finite=Number.isFinite;
const POOL=44;
export const fix=n=>Math.round(n*100)/100;
// Seconds a trend line looks ahead.
export const TREND_S=6;
// The last wheel of each set of units: how much one face is worth, and the faces it carries.
const TENS=Array.from({length:10},(_,i)=>String(i)),TWENTIES=['00','20','40','60','80'];
export const WHEELS={speed:{aviation:{step:1,faces:TENS},si:{step:1,faces:TENS}},altitude:{aviation:{step:20,faces:TWENTIES},si:{step:1,faces:TENS}}};

// Where each wheel stands for this value: the last one between two faces, the others on a face until the wheel below them
// passes from its last face back to its first.
export function wheelPositions(value,{step,faces},upper){
  const size=Math.abs(value)/step,last=size%faces.length;
  let turns=Math.floor(size/faces.length),carry=Math.max(0,last-(faces.length-1));
  const out=[last];
  for(let i=0;i<upper;i++){
    const digit=turns%10;
    out.push(turns||carry?digit+carry:null);
    carry=digit===9?carry:0;turns=Math.floor(turns/10);
  }
  return out;
}

// `last` and `others` say where the wheels stand: centre, width, size of the figures and, for the last, its window.
export class DrumReadout{
  constructor(document,id,cy,{last,others}){
    this.cy=cy;this.others=others.length;
    const s=(tag,props,...children)=>svg(document,tag,props,...children);
    this.group=s('g',{class:'pfd-drum',visibility:'hidden','aria-hidden':'true'});
    this.wheels=[last,...others].map((place,i)=>{
      const clip=`cockpit-drum-${id}-${i}`,half=place.window/2,line=place.size*(i?1.25:1.12),text=s('text',{class:'pfd-drum-face','text-anchor':'middle','font-size':place.size}),turned=s('g',{},text);
      this.group.append(s('clipPath',{id:clip},s('rect',{x:place.x-place.width/2,y:cy-half,width:place.width,height:place.window})),
        s('g',{'clip-path':`url(#${clip})`},turned));
      return {text,turned,line,x:place.x,size:place.size,document};
    });
    this.minus=s('text',{class:'pfd-drum-face','text-anchor':'middle',x:others.at(-1).x,y:cy+others[0].size*.34,'font-size':others[0].size,visibility:'hidden',text:'−'});
    this.group.append(this.minus);
    for(const wheel of this.wheels.slice(1))this.setFaces(wheel,TENS);
  }
  setFaces(wheel,faces){
    const around=2,count=faces.length;
    wheel.text.replaceChildren(...Array.from({length:count+2*around},(_,i)=>svg(wheel.document,'tspan',
      {x:wheel.x,y:fix(this.cy+wheel.size*.35-(i-around)*wheel.line),text:faces[(i-around+count)%count]})));
  }
  paint(value,spec){
    // A value with more digits than there are wheels is written out by the readout behind them instead.
    const shown=finite(value)&&Math.abs(value)<spec.step*(spec.faces.length*10**this.others-1);
    attr(this.group,'visibility',shown?'visible':'hidden');
    if(!shown)return false;
    if(this.spec!==spec){this.spec=spec;this.setFaces(this.wheels[0],spec.faces);}
    wheelPositions(value,spec,this.others).forEach((at,i)=>{
      const {turned,line}=this.wheels[i];
      attr(turned,'visibility',at===null?'hidden':'inherit');
      if(at!==null)attr(turned,'transform',`translate(0 ${fix(at*line)})`);
    });
    attr(this.minus,'visibility',value<=-spec.step/2?'inherit':'hidden');
    return true;
  }
}

// A tape: a pool of ticks and numbers that are moved, never rebuilt, the line that says where the value will be in six
// seconds, and the mark of the value that was selected.
export function buildTape(document,{x,width,edge,title,cy,top,bottom}){
  const s=(tag,props,...children)=>svg(document,tag,props,...children),clip=`cockpit-clip-${title}`,right=edge==='right';
  const ticks=s('g',{});
  ticks._tickRows=Array.from({length:POOL},()=>{
    const line=s('line',{class:'pfd-tick',visibility:'hidden'}),text=s('text',{class:'pfd-tape-number','text-anchor':right?'end':'start',visibility:'hidden'});
    ticks.append(line,text);return {line,text};
  });
  const rail=right?x+width-3:x+3;
  const trend=s('path',{class:'pfd-trend',visibility:'hidden'});
  const bug=s('path',{class:'pfd-bug',visibility:'hidden',
    d:right?`M${x+width} ${cy-11}h-9v6l7 5l-7 5v6h9z`:`M${x} ${cy-11}h9v6l-7 5l7 5v6h-9z`});
  const group=s('g',{class:'pfd-tape','data-tape':title},s('defs',{},s('clipPath',{id:clip},s('rect',{x,y:top,width,height:bottom-top}))),
    s('rect',{class:'pfd-tape-bg',x,y:top,width,height:bottom-top}),s('g',{'clip-path':`url(#${clip})`},ticks,trend,bug));
  return {group,ticks,trend,bug,rail};
}

// Every mark stands at its own value on the tape and the tape slides as one, so a frame of a moving tape is one attribute.
export function paintTape(tape,value,set,{edge,x,width,cy,top,bottom,rate=null,selected=null}){
  const half=(bottom-top)/2,right=edge==='right',rows=tape.ticks._tickRows,slots=[];
  // A number stays with its node while it is on the tape, so sliding by one mark does not rewrite them all.
  for(const mark of tapeMarks(value,{...set,half:Math.max(cy-top,bottom-cy)}))slots[((Math.round(mark.n/set.tickStep)%POOL)+POOL)%POOL]=mark;
  rows.forEach(({line,text},i)=>{
    const mark=slots[i];
    if(!mark||(right&&mark.n<0)){attr(line,'visibility','hidden');attr(text,'visibility','hidden');return;}
    const shape=(mark.label?'L':'S')+(right?'R':'L');
    if(line._shape!==shape){
      const length=mark.label?13:7;line._shape=shape;
      for(const [key,v] of Object.entries({x1:right?x+width-length:x,x2:right?x+width:x+length}))attr(line,key,v);
    }
    const at=fix(-mark.n*set.px),y=cy+mark.offset;
    // By its ends and not by a transform: every transform in the drawing is a layer the browser sorts on every frame.
    attr(line,'y1',at);attr(line,'y2',at);attr(line,'visibility','visible');
    // A number that would run under the readout is left off, as is one off the tape.
    const show=mark.label&&Math.abs(mark.offset)>31&&y>top+9&&y<bottom-7;
    attr(text,'visibility',show?'visible':'hidden');
    if(mark.label){attr(text,'x',right?x+width-18:x+18);attr(text,'y',fix(at+6));
      if(text._n!==mark.n){text._n=mark.n;text.textContent=String(mark.n);}}
  });
  if(finite(value))attr(tape.ticks,'transform',`translate(0 ${fix(cy+value*set.px)})`);
  const ahead=finite(value)&&finite(rate)?rate*TREND_S*set.px:0,limit=Math.min(half,cy-top,bottom-cy);
  attr(tape.trend,'visibility',Math.abs(ahead)>3?'visible':'hidden');
  if(Math.abs(ahead)>3)attr(tape.trend,'d',`M${tape.rail} ${cy}V${fix(cy-Math.max(-limit,Math.min(limit,ahead)))}`);
  const chosen=finite(value)&&finite(selected);
  attr(tape.bug,'visibility',chosen?'visible':'hidden');
  if(chosen)attr(tape.bug,'transform',`translate(0 ${fix(Math.max(top-cy,Math.min(bottom-cy,(value-selected)*set.px)))})`);
}
