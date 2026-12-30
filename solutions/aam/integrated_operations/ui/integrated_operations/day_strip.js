// The day at the foot of the map: how many aircraft are in the air, from the first flight to the last, as one soft curve
// with a bead at the present moment, and to its left what the day is doing now. Pointing at the curve reads the time and
// the number there; pressing or dragging goes to that time, as the timeline does.
//
// It holds no clock and no traffic of its own. Whoever shows a day gives the curve once and the present as often as it
// likes (operations_watch.js for the monitored day, scenario_strip.js for a calculated one). Nothing is written while
// nothing changes.
import {updateReadout} from '../../../../../platform/web/dom_builder.js';
import {clockText,totalsAt} from './watch_day.js';

const IN_AIR=new Set(['takeoff','climb','cruise','hold','descent','landing']);
// Who is at each vertiport, on the way there and gone from it, from the aircraft of the moment. An aircraft that lifts off
// has left, and one is there from the moment it stands on the ground.
export function portPresence(rows){
  const ports=new Map(),of=id=>{
    let port=ports.get(id);
    if(!port)ports.set(id,port={here:0,inbound:0,outbound:0});
    return port;
  };
  for(const {flight,phase} of rows){
    if(!flight)continue;
    if(IN_AIR.has(phase)){of(flight.origin).outbound++;of(flight.destination).inbound++;}
    else of(phase==='gate_out'?flight.origin:flight.destination).here++;
  }
  return ports;
}

// ---- the curve ----------------------------------------------------------------
const STEP=8,SPREAD=14,MARGIN=14;
// From the first minute with an aircraft in the air to the last, with a little quiet on either side. Null without any.
export function flownSpan(counts){
  const from=counts?.findIndex(n=>n>0)??-1;
  if(from<0)return null;
  return {from:Math.max(0,from-MARGIN),to:Math.min(counts.length-1,counts.findLastIndex(n=>n>0)+MARGIN)};
}
// The numbers of every minute as a line that can be followed: each point is the weighted mean of the minutes round it, and
// the line begins and ends on nothing.
export function softCurve(counts){
  const span=flownSpan(counts);
  if(!span)return null;
  const weights=[],reach=SPREAD*2;
  for(let i=-reach;i<=reach;i++)weights.push(Math.exp(-i*i/(SPREAD*SPREAD)));
  const steps=Math.max(2,Math.round((span.to-span.from)/STEP)),points=[];
  for(let k=0;k<=steps;k++){
    const minute=span.from+(span.to-span.from)*k/steps,middle=Math.round(minute);
    let sum=0,all=0;
    weights.forEach((weight,i)=>{sum+=weight*(counts[middle+i-reach]??0);all+=weight;});
    points.push({minute,value:k===0||k===steps?0:sum/all});
  }
  return {...span,points,most:Math.max(1e-6,...points.map(p=>p.value))};
}
// The value of the soft curve at a minute.
export function curveAt(curve,minute){
  const {from,to,points}=curve,place=(Math.max(from,Math.min(to,minute))-from)/(to-from)*(points.length-1);
  const i=Math.min(points.length-2,Math.floor(place)),f=place-i;
  return points[i].value*(1-f)+points[i+1].value*f;
}
// The curve as the path of an SVG this many pixels wide and high: rounded through the middle of every two points.
export function curvePath(curve,width,height,top=3){
  const {from,to,points,most}=curve,place=p=>[(p.minute-from)/(to-from)*width,height-(height-top)*p.value/most];
  const n=value=>String(Math.round(value*10)/10);
  const at=points.map(place),line=['M'+n(at[0][0])+' '+n(at[0][1])];
  for(let i=1;i<at.length-1;i++){
    const [x,y]=at[i],[nx,ny]=at[i+1];
    line.push('Q'+n(x)+' '+n(y)+' '+n((x+nx)/2)+' '+n((y+ny)/2));
  }
  const end=at.at(-1);line.push('L'+n(end[0])+' '+n(end[1]));
  return line.join('');
}
// The clock hours to write under the curve: every third one, or every sixth where there is little room.
export function hourMarks(start,{from,to},width){
  const first=start+from*60,last=start+to*60,every=width/((last-first)/3600)<22?6:3,marks=[];
  for(let hour=Math.ceil(first/3600);hour*3600<=last;hour++)if(hour%every===0){
    const share=(hour*3600-first)/(last-first);
    if(share*width>9&&(1-share)*width>9)marks.push({hour:String(((hour%24)+24)%24).padStart(2,'0'),share});
  }
  return marks;
}
// How many flights leave in each clock hour of the day.
export function hourlyDepartures(flights){
  const hours=new Map();
  for(const {departure,scheduled} of flights){
    const at=departure??scheduled;
    if(Number.isFinite(at))hours.set(Math.floor(at/3600),(hours.get(Math.floor(at/3600))??0)+1);
  }
  return hours;
}
// Where the bead stands for a time: on the curve while there are flights, and at the nearer end while there are none.
export function beadPlace(curve,start,time,day=86400){
  const minute=(time-start)/60;
  if(minute>=curve.from&&minute<=curve.to)return {minute,quiet:false};
  const after=((minute-curve.to)%(day/60)+day/60)%(day/60),before=((curve.from-minute)%(day/60)+day/60)%(day/60);
  return {minute:before<after?curve.from:curve.to,quiet:true};
}

// The minute at which the busiest hour of the day begins.
export function busiestHour(curve){
  if(curve.busy!==undefined)return curve.busy;
  let best=curve.from,most=-1;
  for(let from=curve.from;from+60<=curve.to;from+=5){
    let sum=0;
    for(let minute=0;minute<=60;minute+=10)sum+=curveAt(curve,from+minute);
    if(sum>most){most=sum;best=from;}
  }
  return curve.busy=best;
}

let sheet=null;
const svg=(document,name,attributes={},...children)=>{
  const node=document.createElementNS('http://www.w3.org/2000/svg',name);
  for(const [key,value] of Object.entries(attributes))node.setAttribute(key,value);
  node.append(...children);return node;
};

// The curve alone (`day` is its node), for a strip that has its own numbers and buttons. The busiest hour is marked on it.
export class DayCurve{
  // `onSeek(seconds)`: a time of the day was asked for; without it the curve is only read.
  constructor({document=globalThis.document,english=false,onSeek=null}={}){
    Object.assign(this,{document,english,onSeek});
    const t=this.t=(ko,en)=>english?en:ko,el=this.el=(tag,name,...children)=>{
      const node=document.createElement(tag);if(name)node.className=name;node.append(...children);return node;};
    if(!sheet?.isConnected){
      sheet=document.createElement('link');sheet.rel='stylesheet';sheet.href=new URL('./day_strip.css',import.meta.url).href;
      document.head.append(sheet);
    }
    const id='day-strip-'+(DayStrip.count=(DayStrip.count??0)+1);
    const stop=(offset,share)=>svg(document,'stop',{offset,'stop-color':'currentColor','stop-opacity':share});
    this.flown=svg(document,'rect',{x:0,y:0,width:0,height:'100%'});
    const area=()=>svg(document,'path',{fill:`url(#${id}-fill)`}),line=()=>svg(document,'path',{class:'day-strip__line'});
    this.areas=[area(),area()];this.lines=[line(),line()];
    this.chart=svg(document,'svg',{'aria-hidden':'true'},
      svg(document,'defs',{},svg(document,'linearGradient',{id:id+'-fill',x1:0,y1:0,x2:0,y2:1},stop('0',.62),stop('1',.10)),
        svg(document,'clipPath',{id:id+'-flown'},this.flown)),
      svg(document,'g',{class:'day-strip__ahead'},this.areas[0],this.lines[0]),
      svg(document,'g',{'clip-path':`url(#${id}-flown)`},this.areas[1],this.lines[1]));
    this.bead=el('i','day-strip__bead');this.seen=el('i','day-strip__seen');this.tip=el('span','day-strip__tip');
    this.hours=el('div','day-strip__hours');
    this.busy=el('i','day-strip__busy');
    this.slider=el('input');Object.assign(this.slider,{type:'range',min:'0',max:'1',step:'60',value:'0'});
    this.slider.setAttribute('aria-label',t('운항일 탐색 시각','Service day playback time'));
    if(!onSeek)this.slider.disabled=true;
    this.day=el('div','day-strip__day',this.busy,this.chart,this.seen,this.bead,this.hours,this.slider,this.tip);
    this.slider.addEventListener('input',()=>{
      const minute=this.curve.from+Number(this.slider.value)/60;
      this.point(minute);this.onSeek?.(this.start+minute*60);
    });
    this.day.addEventListener('pointermove',event=>this.read(event));
    this.day.addEventListener('pointerdown',event=>this.read(event));
    for(const name of ['pointerleave','pointercancel'])this.day.addEventListener(name,()=>this.point(null));
    this.slider.addEventListener('blur',()=>this.point(null));
    const view=document.defaultView;
    if(view?.ResizeObserver){this.size=new view.ResizeObserver(()=>this.lay());this.size.observe(this.day);}
  }
  // The day: how many aircraft are in the air in every minute from `start` (seconds of its first day), and its flights.
  setDay({start,counts}){
    this.start=start;this.counts=counts;this.curve=softCurve(counts??[]);
    this.laid=null;this.bead.style.transform='';
    if(this.curve){this.slider.max=String(Math.round((this.curve.to-this.curve.from)*60));this.lay();}
  }
  get ready(){return Boolean(this.curve);}
  // Drawn for the size it has, in whole pixels: a stretched curve would have a line of uneven width.
  lay(){
    if(!this.curve)return;
    const width=Math.round(this.day.clientWidth),height=Math.round(this.chart.getBoundingClientRect?.().height||this.day.clientHeight);
    if(!(width>40&&height>8)||this.laid===width+'x'+height)return;
    this.laid=width+'x'+height;this.width=width;this.height=height;
    this.chart.setAttribute('viewBox',`0 0 ${width} ${height}`);
    const line=curvePath(this.curve,width,height),area=line+`L${width} ${height}L0 ${height}Z`;
    for(const path of this.lines)path.setAttribute('d',line);
    for(const path of this.areas)path.setAttribute('d',area);
    this.hours.replaceChildren(...hourMarks(this.start,this.curve,width).map(({hour,share})=>{
      const mark=this.document.createElement('span');mark.textContent=hour;mark.style.left=(share*100).toFixed(2)+'%';return mark;
    }));
    const {from,to}=this.curve,busy=busiestHour(this.curve);
    this.busy.style.left=(100*(busy-from)/(to-from)).toFixed(2)+'%';this.busy.style.width=(6000/(to-from)).toFixed(2)+'%';
    this.shown=null;if(this.time!==undefined)this.place(this.time);
  }
  spot(minute){
    const {from,to,most}=this.curve;
    return {x:(minute-from)/(to-from)*this.width,y:this.height-(this.height-3)*curveAt(this.curve,minute)/most};
  }
  place(time){
    this.time=time;
    if(!this.curve||!this.width)return;
    const {minute,quiet}=beadPlace(this.curve,this.start,time),{x,y}=this.spot(minute),shown=Math.round(x*4)+','+Math.round(y*4)+quiet;
    if(shown===this.shown)return;
    this.shown=shown;
    this.bead.style.transform=`translate(${x.toFixed(2)}px,${y.toFixed(2)}px)`;
    if(this.bead.dataset.quiet!==String(quiet))this.bead.dataset.quiet=String(quiet);
    this.flown.setAttribute('width',(quiet&&minute===this.curve.from?0:x).toFixed(1));
    this.slider.value=String(Math.round((minute-this.curve.from)*60));
    this.slider.setAttribute('aria-valuetext',clockText(time,true));
  }
  read(event){
    if(!this.curve||!this.width)return;
    const box=this.day.getBoundingClientRect(),share=Math.max(0,Math.min(1,(event.clientX-box.left)/box.width));
    this.point(this.curve.from+share*(this.curve.to-this.curve.from));
  }
  // What the pointer is on: the time and how many are in the air then.
  point(minute){
    const on=minute!==null&&Boolean(this.curve&&this.width);
    if(this.day.dataset.reading!==String(on))this.day.dataset.reading=String(on);
    if(!on)return;
    const {x,y}=this.spot(minute),number=Math.round(this.counts[Math.round(minute)]??0);
    this.seen.style.transform=`translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
    const from=busiestHour(this.curve),most=minute>=from&&minute<=from+60;
    updateReadout(this.tip,clockText(this.start+minute*60,true)+this.t(', '+number+'대',', '+number)+(most?this.t(', 가장 붐비는 시간',', busiest hour'):''));
    const half=this.tip.offsetWidth/2+2;
    this.tip.style.transform=`translate(${Math.max(half,Math.min(this.width-half,x)).toFixed(1)}px,0)`;
  }
  destroy(){this.size?.disconnect();this.day.remove();}
}

// The curve with three numbers before it, a strip of its own.
export class DayStrip extends DayCurve{
  // `onLive`: back to the present. `last`: the name of the third number where it is not the share of arrivals on time.
  constructor({onLive=null,last=null,...options}={}){
    super(options);
    this.onLive=onLive;
    const {t,el}=this,figure=(key,label)=>{
      const value=el('dd');value.textContent='—';this[key]=value;
      const name=el('dt');name.textContent=label;
      return el('div','',name,value);
    };
    this.now=el('dl','day-strip__now',figure('flying',t('비행 중','Airborne')),figure('leaving',t('이번 시간 출발','This hour')),
      figure('last',last??t('정시 도착','On time')));
    this.live=el('button','adt-btn day-strip__live');this.live.type='button';this.live.textContent=t('실시간','Live');this.live.hidden=true;
    this.live.onclick=()=>this.onLive?.();
    this.node=el('div','day-strip',this.now,this.day,this.live);
    this.node.setAttribute('role','group');this.node.setAttribute('aria-label',t('하루 운항','Service day'));
    this.node.dataset.on='false';this.node.inert=true;
  }
  setDay({start,counts,flights=[],source=null}){
    this.source=source;this.byHour=hourlyDepartures(flights);this.lastTotals=-Infinity;
    super.setDay({start,counts});
    if(!this.curve)this.show(false);
  }
  // Answers whether that changed anything.
  show(on){
    on=Boolean(on&&this.curve);
    if(this.node.dataset.on===String(on))return false;
    this.node.dataset.on=String(on);this.node.inert=!on;
    if(!on)this.point(null);
    return true;
  }
  // The present: the time, how many fly now, and whether the clock is the real one. `last`: the third number, where the
  // day's own arrivals do not tell it.
  update({time,flying,live=true,last=null}){
    this.place(time);
    // While the tracks of a time are still on their way, the day itself knows how many fly then.
    if(!Number.isFinite(flying)&&this.curve)flying=beadPlace(this.curve,this.start,time).quiet?0:this.counts[Math.floor((time-this.start)/60)];
    updateReadout(this.flying,Number.isFinite(flying)?String(flying):'—');
    if(this.live.hidden!==live)this.live.hidden=live;
    if(time>=this.lastTotals&&time-this.lastTotals<5)return;
    this.lastTotals=time;
    updateReadout(this.leaving,String(this.byHour.get(Math.floor(time/3600))??0));
    const pct=this.source?totalsAt(this.source,time).onTimePct:null;
    updateReadout(this.last,last!=null?String(last):pct==null?'—':Math.round(pct)+'%');
  }
  destroy(){super.destroy();this.node.remove();}
}
