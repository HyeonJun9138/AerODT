// A line graph of one flight, or of two beside each other, over the time since its start (2026-12-26). The pages of
// the flight simulation read their numbers here: pointing at the graph, or the arrow keys on it, puts one cursor on
// every graph of the page and the value at that moment beside its name. It draws what it is given and computes nothing.
import {buildElement,buildSvg} from '../../../../../platform/web/dom_builder.js';
import {clock} from '../../../../../platform/web/flight_plan.js';

const finite=Number.isFinite;
const TIME_STEPS=[10,20,30,60,120,180,300,600,900,1200,1800,3600];
// Round numbers that cover a range: at most `about` steps between the first and the last.
export function valueTicks(low,high,about=4){
  if(!finite(low)||!finite(high))return [0,1];
  if(high<=low){const pad=Math.abs(low)*.05||1;low-=pad;high+=pad;}
  const rough=(high-low)/about,power=10**Math.floor(Math.log10(rough));
  const step=[1,2,2.5,5,10].map(m=>m*power).find(s=>s>=rough-power*1e-9)??10*power;
  const first=Math.floor(low/step+1e-9),last=Math.ceil(high/step-1e-9),ticks=[];
  for(let i=first;i<=last;i++)ticks.push(Number((i*step).toPrecision(12)));
  return ticks;
}
export function timeTicks(duration,about=4){
  const step=TIME_STEPS.find(s=>duration/s<=about)??Math.ceil(duration/about/3600)*3600,ticks=[];
  for(let t=0;t<=duration+1e-6;t+=step)ticks.push(t);
  return ticks;
}
const digitsFor=ticks=>{const step=Math.abs((ticks[1]??1)-(ticks[0]??0))||1;return step>=1&&Number.isInteger(step)?0:Math.min(3,Math.max(1,Math.ceil(-Math.log10(step)+1e-9)));};
const text=(value,digits)=>value.toLocaleString('en-US',{minimumFractionDigits:digits,maximumFractionDigits:digits});

// The value at one moment: between two neighbouring points, or the later one of a step. Null in a gap.
export function valueAt(points,time){
  if(!points?.length||!finite(time)||time<points[0][0]||time>points.at(-1)[0])return null;
  let low=0,high=points.length-1;
  while(high-low>1){const mid=(low+high)>>1;if(points[mid][0]<=time)low=mid;else high=mid;}
  const [t0,v0]=points[low],[t1,v1]=points[high];
  if(time<=t0)return finite(v0)?v0:null;
  if(time>=t1)return finite(v1)?v1:null;
  if(!finite(v0)||!finite(v1))return null;
  return v0+(v1-v0)*(time-t0)/(t1-t0);
}

// One pen stroke per unbroken part. Of the points that share a pixel column the first, lowest, highest and last are
// drawn, so a narrow peak stays in a record of many thousand samples.
export function linePath(points,x,y){
  let path='',pen='M',cell=null,held=[];
  const put=point=>{path+=pen+x(point[0]).toFixed(1)+','+y(point[1]).toFixed(1);pen='L';};
  const flush=()=>{
    if(!held.length)return;
    let low=0,high=0;
    held.forEach((p,i)=>{if(p[1]<held[low][1])low=i;if(p[1]>held[high][1])high=i;});
    for(const i of [...new Set([0,low,high,held.length-1])].sort((a,b)=>a-b))put(held[i]);
    held=[];
  };
  for(const point of points){
    if(!finite(point[1])){flush();pen='M';cell=null;continue;}
    const at=Math.floor(x(point[0]));
    if(at!==cell){flush();cell=at;}
    held.push(point);
  }
  flush();
  return path;
}

// `series`: [{name, tone, points:[[seconds, value|null], ...]}]; `tone` is the colour's name in flight_chart.css.
// `digits`: decimals of a value read at the cursor. `onCursor(seconds|null)` hears where the pointer is.
export function flightChart({document,label,unit='',digits=1,zero=false,small=false,timeLabel='',onCursor=()=>{}}){
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  const svg=(tag,props,...children)=>buildSvg(document,tag,props,...children);
  const window=document.defaultView??globalThis;
  const values=el('span',{class:'fc-values'}),plot=svg('svg',{class:'fc-plot',tabindex:0,role:'img','aria-label':label});
  const root=el('figure',{class:'fc','data-size':small?'small':'large'},
    el('figcaption',{class:'fc-head'},el('b',{text:label}),unit?el('small',{text:unit}):null,values),plot);
  let series=[],duration=0,cursor=null,frame=0,box=null,line=null,dots=[],disposed=false;
  const inset=small?{left:34,right:10,top:8,bottom:20}:{left:52,right:16,top:12,bottom:timeLabel?44:26};

  function paint(){
    frame=0;
    if(disposed)return;
    const width=Math.round(plot.clientWidth??0),height=Math.round(plot.clientHeight??0);
    if(width<60||height<40)return;
    plot.setAttribute('viewBox',`0 0 ${width} ${height}`);
    const numbers=series.flatMap(one=>one.points.map(point=>point[1])).filter(finite);
    if(!numbers.length||!duration){plot.replaceChildren();box=null;return;}
    let low=Infinity,high=-Infinity;
    for(const value of numbers){if(value<low)low=value;if(value>high)high=value;}
    if(zero)low=Math.min(0,low);
    const ticks=valueTicks(low,high,small?2:5),shown=digitsFor(ticks);
    const right=width-inset.right,bottom=height-inset.bottom;
    const x=t=>inset.left+t/duration*(right-inset.left);
    const y=v=>bottom-(v-ticks[0])/(ticks.at(-1)-ticks[0])*(bottom-inset.top);
    box={x,y,left:inset.left,right,top:inset.top,bottom};
    const parts=[];
    for(const tick of ticks)parts.push(
      svg('line',{class:'fc-grid',x1:inset.left,x2:right,y1:Math.round(y(tick))+.5,y2:Math.round(y(tick))+.5}),
      svg('text',{class:'fc-tick',x:inset.left-6,y:y(tick)+4,'text-anchor':'end',text:text(tick,shown)}));
    for(const tick of timeTicks(duration,Math.max(2,Math.floor((right-inset.left)/(small?72:110)))))parts.push(
      small?null:svg('line',{class:'fc-grid',x1:Math.round(x(tick))+.5,x2:Math.round(x(tick))+.5,y1:inset.top,y2:bottom}),
      svg('text',{class:'fc-tick',x:x(tick),y:bottom+15,'text-anchor':tick===0?'start':x(tick)>right-14?'end':'middle',text:clock(tick)}));
    if(timeLabel&&!small)parts.push(svg('text',{class:'fc-axis',x:right,y:height-8,'text-anchor':'end',text:timeLabel}));
    for(const one of series){
      const path=linePath(one.points,x,y);
      if(small&&series.length===1&&path&&!path.slice(1).includes('M'))parts.push(svg('path',{class:'fc-area','data-tone':one.tone,
        d:`${path}L${x(one.points.at(-1)[0]).toFixed(1)},${bottom}L${x(one.points[0][0]).toFixed(1)},${bottom}Z`}));
      parts.push(svg('path',{class:'fc-line','data-tone':one.tone,d:path,fill:'none'}));
    }
    line=svg('line',{class:'fc-cursor',y1:inset.top,y2:bottom});
    dots=series.map(one=>svg('circle',{class:'fc-dot','data-tone':one.tone,r:small?3.5:4.5}));
    plot.replaceChildren(...parts.filter(Boolean),line,...dots);
    point();
  }
  // The cursor's line, a dot on each curve and the value beside the graph's name.
  function point(){
    const at=cursor!=null&&box?Math.max(0,Math.min(duration,cursor)):null;
    if(line)line.style.display=at==null?'none':'';
    if(line&&at!=null){const x=box.x(at);line.setAttribute('x1',x);line.setAttribute('x2',x);}
    values.replaceChildren(...series.map((one,i)=>{
      const value=at==null?null:valueAt(one.points,at);
      if(dots[i]){
        dots[i].style.display=value==null?'none':'';
        if(value!=null&&box){dots[i].setAttribute('cx',box.x(at));dots[i].setAttribute('cy',box.y(value));}
      }
      // A moment without a value stays empty, as in the tables of the program.
      if(value==null&&series.length===1)return null;
      return el('span',{'data-tone':one.tone},one.name?el('i',{text:one.name}):null,
        value==null?null:el('b',{text:text(value,digits)}));
    }).filter(Boolean),...(at==null||small?[]:[el('time',{text:clock(at)})]));
  }
  const ask=()=>{if(!frame&&!disposed)frame=(window.requestAnimationFrame??setTimeout)(paint);};
  const hear=event=>{
    if(!box)return;
    const rect=plot.getBoundingClientRect(),x=event.clientX-rect.left;
    onCursor(Math.max(0,Math.min(duration,(x-box.left)/(box.right-box.left)*duration)));
  };
  plot.addEventListener('pointermove',hear);
  plot.addEventListener('pointerdown',hear);
  plot.addEventListener('pointerleave',event=>{if(event.pointerType!=='touch')onCursor(null);});
  plot.addEventListener('blur',()=>onCursor(null));
  plot.addEventListener('keydown',event=>{
    const move={ArrowRight:1,ArrowLeft:-1}[event.key];
    if(!move||!duration)return;
    event.preventDefault();
    onCursor(Math.max(0,Math.min(duration,(cursor??0)+move*duration/(event.shiftKey?20:100))));
  });
  const observer=window.ResizeObserver?new window.ResizeObserver(ask):null;
  observer?.observe(plot);
  return {root,
    draw(next,length){series=next??[];duration=length??Math.max(0,...series.map(one=>one.points.at(-1)?.[0]??0));cursor=null;paint();ask();},
    setCursor(seconds){cursor=seconds;point();},
    destroy(){disposed=true;observer?.disconnect();if(frame)(window.cancelAnimationFrame??clearTimeout)(frame);root.remove();}};
}
