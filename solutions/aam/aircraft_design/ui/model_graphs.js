// The graphs of the step 6자유도 모델: curves on a canvas with their values under the pointer, bars, the drawing of the
// aircraft and of the neutral point. Colours come from model_page.css, so a change of the theme only paints again.
import {num,escapeText as esc} from '../../aircraft_analysis/ui/instruments.js';
import {niceTicks,format} from '../../aircraft_analysis/ui/vehicle_vdt/series_plot.js';
import {drawing} from './drafting.js';

export function graph(document,spec,t,link){
  const node=document.createElement('figure');
  node.className='am-graph am-graph--'+spec.kind;
  if(spec.wide)node.dataset.wide='';
  if(spec.tall)node.dataset.tall='';
  node.innerHTML=`<figcaption><b>${esc(spec.title)}</b>${legend(spec)}</figcaption>`;
  if(spec.kind==='lines')return new LineGraph(node,spec,link);
  const body=document.createElement('div');
  body.className='am-graph__body';
  body.innerHTML={bars,ratio,plan,chord}[spec.kind](spec,t);
  node.append(body);
  if(spec.kind!=='plan')return {node,stop(){}};
  const drawn=body.querySelector('svg'),watch=new document.defaultView.ResizeObserver(()=>keepReadable(drawn));
  watch.observe(drawn);
  return {node,stop:()=>watch.disconnect()};
}
// The drawing shrinks with its card, its words no further than 11 px.
export function keepReadable(svg){
  const scale=svg.getScreenCTM()?.a;
  if(scale>0)svg.style.setProperty('--am-letter',Math.max(14,11/scale).toFixed(1)+'px');
}

const key=(tone,name,quiet)=>`<span class="am-key" data-tone="${tone}"${quiet?' data-quiet':''}>${esc(name)}</span>`;
function legend(spec){
  const series=spec.kind==='chord'?spec.points:spec.series;
  if(series&&(series.length>1||series[0]?.tone!=='plain'))
    return `<span class="am-legend">${[...series].sort((a,b)=>(a.quiet?1:0)-(b.quiet?1:0)).map(s=>key(s.tone,s.name,s.quiet)).join('')}</span>`;
  return '';
}

// Rows of one or two bars from a common zero, each with its value. With `signs` the zero stands where the values need it and a
// negative one goes to the left: what holds an aircraft and what turns it over must not look alike.
function bars({rows,unit,digits,signs}){
  const all=rows.flatMap(row=>row.values.map(v=>v.value)),low=signs?Math.min(0,...all):0;
  const most=Math.max((signs?Math.max(0,...all)-low:Math.max(...all.map(Math.abs))),1e-12);
  const side=value=>signs?` data-side="${value<0?'left':'right'}"`:'';
  const start=value=>signs?`;--x:${(100*(Math.min(value,0)-low)/most).toFixed(2)}%`:'';
  return `<div class="am-bars">${rows.map(row=>`<div class="am-bar"><span>${esc(row.name)}</span><div>${row.values.map(v=>
    `<i data-tone="${v.tone}"${v.quiet?' data-quiet':''}${v.value<0&&!v.text?' data-below':''}${side(v.value)} style="--w:${(100*Math.abs(v.value)/most).toFixed(2)}%${start(v.value)}"></i>
     <b${v.quiet?' data-quiet':''}>${v.text??num(v.value,digits)}${unit||v.note?`<small>${unit}${v.note?`<em>${v.note}</em>`:''}</small>`:''}</b>`).join('')}</div></div>`).join('')}</div>`;
}

// How far the lattice stands from the estimate: the middle line is the estimate.
function ratio({rows}){
  const far=Math.max(.5,...rows.map(row=>Math.abs(row.value-1)))*1.08;
  const place=value=>50+50*Math.max(-1,Math.min(1,(value-1)/far));
  return `<div class="am-ratio">${rows.map(row=>{
    const end=place(row.value),from=Math.min(50,end);
    return `<div class="am-bar"><span>${esc(row.name)}</span><div class="am-ratio__track">
      <i data-tone="avl" style="left:${from.toFixed(2)}%;width:${Math.abs(end-50).toFixed(2)}%"></i></div>
      <b>${num(100*row.value,0)}<small>%</small></b></div>`;
  }).join('')}</div>`;
}

const plan=({design,geometry},t)=>`<svg class="am-plan" viewBox="0 0 480 400" role="img" aria-label="${t('평면 배치','Plan view')}">${
  drawing(design,geometry,t,false,false)}</svg>`;

// The mean chord seen from the side, the centre of gravity on it and the points where the lift of a change of angle acts.
function chord({geometry:g,points},t){
  const nose=g.wing_x_m+.25*g.chord_m;
  const part=x=>(nose-x)/g.chord_m;                       // of the chord, from its leading edge
  const centre=part(g.cg_m),neutral=points.map(p=>({...p,at:centre+p.margin}));
  const places=[centre,...neutral.map(p=>p.at)],low=Math.min(0,...places.map(p=>p-.1)),high=Math.max(1,...places.map(p=>p+.1));
  const x=value=>20+(value-low)/(high-low)*360,y=104;
  const foil=(sign,fat)=>range(28).map(i=>{
    const s=(1-Math.cos(Math.PI*i/28))/2,thick=5*.13*(.2969*Math.sqrt(s)-.126*s-.3516*s**2+.2843*s**3-.1036*s**4);
    return x(s).toFixed(2)+' '+(y+sign*fat*thick*360/(high-low)).toFixed(2);
  });
  const outline='M'+foil(-1,1.5).join('L')+'L'+foil(1,.95).reverse().join('L')+'Z';
  const cx=x(centre),r=9;
  const chosen=neutral.at(-1);
  const symbol=p=>`<g data-tone="${p.tone}"${p.quiet?' data-quiet':''}><path class="am-neutral" d="M${x(p.at)} ${y-8}l7 14h-14Z"/>
    <path class="am-lead" d="M${x(p.at)} ${y+6}V${y+(p.quiet?102:72)}"/></g>`;
  const word=p=>`<g data-tone="${p.tone}"${p.quiet?' data-quiet':''}>${measure(cx,x(p.at),y+(p.quiet?102:72),num(100*p.margin,1)+' %')}</g>`;
  const aft=x(chosen.at)>=cx;
  // The name over a point, away from the other one but never out of the picture.
  const over=(at,left,name)=>{
    const long=[...name].reduce((sum,letter)=>sum+(letter>'\u1100'?13:7.6),0);
    return `<text x="${left?Math.max(at+5,long+3):Math.min(at-5,397-long)}" y="${y-79}" style="text-anchor:${left?'end':'start'}">${name}</text>`;
  };
  return `<svg class="am-chord" viewBox="0 0 400 232" role="img" aria-label="${t('정적 여유','Static margin')} ${num(100*chosen.margin,1)} %">
    <path class="am-foil" d="${outline}"/><path class="am-lead" d="M${x(0)} ${y}H${x(1)}"/>
    <path class="am-lead" d="M${cx} ${y+r}V${y+(points.length>1?102:72)}"/>${neutral.map(symbol).join('')}${neutral.map(word).join('')}
    <g class="am-centre"><circle cx="${cx}" cy="${y}" r="${r}"/><path d="M${cx} ${y}V${y-r}A${r} ${r} 0 0 1 ${cx+r} ${y}ZM${cx} ${y}V${y+r}A${r} ${r} 0 0 1 ${cx-r} ${y}Z"/></g>
    <path class="am-lead" d="M${cx} ${y-r}V${y-72}M${x(chosen.at)} ${y-9}V${y-72}"/>
    ${over(cx,aft,t('무게중심','CG'))}${over(x(chosen.at),!aft,t('중립점','Neutral point'))}</svg>`;
}
const range=n=>Array.from({length:n+1},(_,i)=>i);
function measure(a,b,y,text){
  const side=b>=a?1:-1,beside=b+side*52;
  const narrow=Math.abs(b-a)<64&&beside>0&&beside<400;
  return `<path class="am-measure" d="M${a} ${y}H${b}M${a} ${y-4}v8M${b} ${y-4}v8"/>`+
    (narrow?`<text x="${b+side*8}" y="${y+4}" style="text-anchor:${side>0?'start':'end'}">${text}</text>`:`<text x="${(a+b)/2}" y="${y-6}">${text}</text>`);
}

const MARGIN={right:16,top:12,bottom:40};

// Curves over a shared axis. The picture of axes and curves stands still in a canvas of its own, only the pointer's marks are
// painted again. `link` joins the graphs of a section that are sampled at the same angles: a point of one shows in all.
export class LineGraph{
  constructor(node,spec,link){
    this.node=node;this.spec=spec;this.link=link;this.hover=-1;
    const document=node.ownerDocument;
    this.window=document.defaultView;
    this.canvas=document.createElement('canvas');
    this.canvas.tabIndex=0;this.canvas.setAttribute('role','img');this.canvas.setAttribute('aria-label',spec.title);
    this.base=document.createElement('canvas');
    this.note=document.createElement('div');this.note.className='am-note';this.note.hidden=true;
    const body=document.createElement('div');body.className='am-graph__body';body.append(this.canvas,this.note);
    node.append(body);
    this.events=new AbortController();
    const opts={signal:this.events.signal},on=(name,act)=>this.canvas.addEventListener(name,act,opts);
    const follow=event=>this.point(this.nearest(event.offsetX,event.offsetY));
    on('pointermove',follow);on('pointerdown',follow);
    on('pointerleave',event=>{if(event.pointerType!=='touch')this.point(-1);});
    on('blur',()=>this.point(-1));
    on('keydown',event=>{
      const step={ArrowLeft:-1,ArrowRight:1}[event.key];if(!step)return;
      event.preventDefault();
      const last=this.longest().x.length-1;
      this.point(Math.max(0,Math.min(last,this.hover<0?(step>0?0:last):this.hover+step)));
    });
    link?.graphs.add(this);
    this.resize=new this.window.ResizeObserver(()=>{this.painted=false;this.ask();});this.resize.observe(this.canvas);
    this.theme=new this.window.MutationObserver(()=>{this.painted=false;this.ask();});
    this.theme.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  }
  stop(){
    this.events.abort();this.resize.disconnect();this.theme.disconnect();this.link?.graphs.delete(this);
    if(this.frame)this.window.cancelAnimationFrame(this.frame);
  }
  longest(){return this.spec.series.reduce((a,b)=>b.x.length>a.x.length?b:a);}
  point(index){
    const all=this.link?[...this.link.graphs]:[this];
    for(const graph of all)if(graph.hover!==index){graph.hover=index;graph.held=graph===this;graph.ask();}
  }
  ask(){if(!this.frame)this.frame=this.window.requestAnimationFrame(()=>{this.frame=0;this.draw();});}
  nearest(px,py){
    if(!this.x)return -1;
    const {spec,x,y}=this,flat=!spec.series[0].index;
    let best=-1,least=Infinity;
    for(const series of flat?[this.longest()]:spec.series)series.x.forEach((value,i)=>{
      const far=flat?Math.abs(x(value)-px):Math.hypot(x(value)-px,y(series.y[i])-py);
      if(far<least){least=far;best=i;}
    });
    return best;
  }
  ranges(){
    const {spec}=this,span=(name,axis)=>{
      const values=spec.series.flatMap(s=>s[name]).concat((spec.marks??[]).map(m=>m[name])).filter(Number.isFinite);
      let low=Math.min(...values),high=Math.max(...values);
      if(axis.zero){low=Math.min(0,low);high=Math.max(0,high);}
      return high>low?[low,high]:[low-1,high+1];
    };
    const [x0,x1]=span('x',spec.x),[y0,y1]=span('y',spec.y),air=(y1-y0)*.07;
    return {x0,x1:spec.series[0].index?x1+(x1-x0)*.04:x1,y0:spec.y.zero&&y0===0?0:y0-air,y1:y1+air};
  }
  draw(){
    const {canvas,base,window}=this,width=canvas.clientWidth,height=canvas.clientHeight;
    if(!width||!height)return;
    const ratio=window.devicePixelRatio||1,w=Math.round(width*ratio),h=Math.round(height*ratio);
    if(canvas.width!==w||canvas.height!==h){canvas.width=base.width=w;canvas.height=base.height=h;this.painted=false;}
    if(!this.painted){this.paint(width,height,ratio);this.painted=true;}
    const c=canvas.getContext('2d');
    c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,w,h);c.drawImage(base,0,0);c.setTransform(ratio,0,0,ratio,0,0);
    if(this.hover>=0)this.pointed(c);
    else{this.marks(c);this.note.hidden=true;}
  }
  ink(name){return this.style.getPropertyValue(name).trim();}
  tone(series){return this.ink('--am-'+series.tone);}
  paint(width,height,ratio){
    const {spec}=this,c=this.base.getContext('2d');
    this.style=this.window.getComputedStyle(this.canvas);
    const {x0,x1,y0,y1}=this.ranges(),family=this.style.fontFamily||'sans-serif';
    const top=MARGIN.top,bottom=height-MARGIN.bottom,right=width-MARGIN.right;
    const up=niceTicks(y0,y1,Math.max(3,Math.min(7,(bottom-top)/42))),said=up.map(v=>format(v,up[1]-up[0]));
    c.font='11px '+family;
    const left=Math.ceil(Math.max(...said.map(text=>c.measureText(text).width)))+32;
    const x=this.x=value=>left+(value-x0)/(x1-x0)*(right-left),y=this.y=value=>bottom-(value-y0)/(y1-y0)*(bottom-top);
    this.frameBox={left,right,top,bottom};this.family=family;
    c.setTransform(ratio,0,0,ratio,0,0);c.clearRect(0,0,width,height);
    const line=(a,b,d,e,ink)=>{c.strokeStyle=ink;c.beginPath();c.moveTo(a,b);c.lineTo(d,e);c.stroke();};
    const grid=this.ink('--adt-color-border'),strong=this.ink('--adt-color-border-strong'),quiet=this.ink('--adt-color-text-2');
    c.lineWidth=1;c.font='11px '+family;c.fillStyle=quiet;c.textBaseline='middle';
    const across=niceTicks(x0,x1,Math.max(3,Math.min(9,(right-left)/70)));
    up.forEach((v,i)=>{
      const at=Math.round(y(v))+.5;line(left,at,right,at,v===0?strong:grid);
      c.textAlign='right';c.fillText(said[i],left-8,at);
    });
    for(const v of across){
      const at=Math.round(x(v))+.5;line(at,top,at,bottom,v===0?strong:grid);
      c.textAlign='center';c.fillText(format(v,across[1]-across[0]),at,bottom+12);
    }
    c.fillStyle=this.ink('--adt-color-text-1');c.font='600 12px '+family;c.textAlign='center';
    c.fillText(spec.x.label,(left+right)/2,height-9);
    c.save();c.translate(11,(top+bottom)/2);c.rotate(-Math.PI/2);c.fillText(spec.y.label,0,0);c.restore();
    c.save();c.beginPath();c.rect(left,top-2,right-left+1,bottom-top+4);c.clip();c.lineJoin=c.lineCap='round';
    for(const guide of spec.guides??[]){
      const at=Math.round(x(guide.x))+.5;c.setLineDash([3,4]);line(at,top,at,bottom,quiet);c.setLineDash([]);
      c.fillStyle=quiet;c.font='12px '+family;c.textAlign='left';c.fillText(guide.name,at+6,top+10);
    }
    for(const series of [...spec.series].sort((a,b)=>(b.quiet?1:0)-(a.quiet?1:0))){
      c.strokeStyle=this.tone(series);c.lineWidth=series.quiet?1.5:2.4;c.setLineDash(series.quiet?[5,4]:[]);
      c.beginPath();series.x.forEach((v,i)=>i?c.lineTo(x(v),y(series.y[i])):c.moveTo(x(v),y(series.y[i])));c.stroke();
    }
    c.setLineDash([]);c.restore();
  }
  dot(c,px,py,ink,size=4.5){
    c.fillStyle=this.ink('--am-ground');c.beginPath();c.arc(px,py,size+2,0,2*Math.PI);c.fill();
    c.fillStyle=ink;c.beginPath();c.arc(px,py,size,0,2*Math.PI);c.fill();
  }
  marks(c){
    const {right,top,bottom}=this.frameBox,bold=this.spec.series.find(s=>!s.quiet)??this.spec.series[0];
    for(const mark of this.spec.marks??[]){
      const px=this.x(mark.x),py=this.y(mark.y);
      this.dot(c,px,py,this.tone(bold));
      c.font='600 12px '+this.family;c.textBaseline='middle';c.fillStyle=this.ink('--adt-color-text-1');
      const {nx,ny}=this.beside(px,py,c.measureText(mark.name).width,14,8,{left:this.frameBox.left+3,right,top,bottom});
      c.textAlign='left';c.fillText(mark.name,nx,ny+7);
    }
  }
  // The place for a word or a note next to a point: the side where it covers least of the curves.
  beside(px,py,w,h,gap,{left,right,top,bottom}){
    const room=(low,high,value)=>Math.max(low,Math.min(high,value));
    let place=null;
    for(const [sideways,up] of [[gap,-h-gap],[-gap-w,-h-gap],[gap,gap],[-gap-w,gap]]){
      const nx=room(left,right-w,px+sideways),ny=room(top,bottom-h,py+up);
      let covered=nx<px&&px<nx+w&&ny<py&&py<ny+h?99:0;
      for(const series of this.spec.series)for(let i=1;i<series.x.length;i++)for(const part of [0,.5]){
        const sx=this.x(series.x[i]+(series.x[i-1]-series.x[i])*part),sy=this.y(series.y[i]+(series.y[i-1]-series.y[i])*part);
        if(sx>nx-3&&sx<nx+w+3&&sy>ny-3&&sy<ny+h+3)covered+=series.quiet?.6:1;
      }
      if(!place||covered<place.covered-.01)place={nx,ny,covered};
    }
    return place;
  }
  pointed(c){
    const {spec,hover}=this,{left,right,top,bottom}=this.frameBox,rows=[];
    let px=null,py=Infinity;
    const parametric=spec.series[0].index,order=[...spec.series].sort((a,b)=>(a.quiet?1:0)-(b.quiet?1:0));
    if(!parametric){
      const base=this.longest(),at=Math.round(this.x(base.x[hover]))+.5;
      c.strokeStyle=this.ink('--adt-color-text-2');c.lineWidth=1;c.setLineDash([3,4]);
      c.beginPath();c.moveTo(at,top);c.lineTo(at,bottom);c.stroke();c.setLineDash([]);
    }
    for(const series of [...order].reverse()){
      if(!(hover<series.x.length))continue;
      const sx=this.x(series.x[hover]),sy=this.y(series.y[hover]);
      this.dot(c,sx,sy,this.tone(series),series.quiet?3.5:4.5);
      if(!series.quiet||px==null)px=sx;
      py=Math.min(py,sy);
    }
    if(px==null){this.note.hidden=true;return;}
    const base=this.longest();
    const say=(axis,value)=>num(value,axis.digits??2)+(axis.unit?(axis.unit==='°'||axis.unit==='%'?'':' ')+axis.unit:'');
    const head=parametric?`${base.indexName} ${num(base.index[hover],0)}${base.indexUnit}`:`${spec.x.name} ${say(spec.x,base.x[hover])}`;
    for(const series of order)if(hover<series.x.length)rows.push(`<li>${key(series.tone,series.name,series.quiet)}<b>${
      parametric?`${spec.x.name} ${say(spec.x,series.x[hover])}, ${spec.y.name} ${say(spec.y,series.y[hover])}`:say(spec.y,series.y[hover])}</b></li>`);
    this.note.innerHTML=`<strong>${head}</strong><ul>${rows.join('')}</ul>`;
    this.note.hidden=false;
    const place=this.beside(px,py,this.note.offsetWidth,this.note.offsetHeight,13,{left:Math.max(6,left-44),right,top:top-8,bottom});
    this.note.style.transform=`translate(${Math.round(place.nx)}px,${Math.round(place.ny)}px)`;
  }
}
