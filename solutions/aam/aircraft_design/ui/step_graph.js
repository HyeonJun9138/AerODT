// The graphs of 제어기 튜닝 and 검증 비행: the curves of model_graphs.js with a clock that runs over them.
import {LineGraph} from './model_graphs.js';
import {escapeText as esc} from '../../aircraft_analysis/ui/instruments.js';

const key=s=>`<span class="am-key" data-tone="${s.tone}"${s.quiet?' data-quiet':''}>${esc(s.name)}</span>`;
export class ClockGraph extends LineGraph{
  // spec: {title,x:{label,name,unit,digits},y:{…},series:[{name,tone,quiet?,x,y}]}. `seek(time)` follows a press on the graph.
  constructor(document,spec,{seek=null,link=null}={}){
    const node=document.createElement('figure');
    node.className='am-graph fd-graph';
    node.innerHTML=`<figcaption><b>${esc(spec.title)}</b><span class="am-legend">${spec.series.length>1?spec.series.map(key).join(''):''}</span></figcaption>`;
    super(node,spec,link);
    this.head=document.createElement('i');this.head.className='fd-now';this.head.hidden=true;
    this.canvas.after(this.head);
    if(!seek)return;
    const opts={signal:this.events.signal};
    const at=event=>{
      if(!this.frameBox)return;
      const {left,right}=this.frameBox,{x0,x1}=this.ranges();
      seek(Math.max(x0,Math.min(x1,x0+(event.offsetX-left)/(right-left)*(x1-x0))));
    };
    this.canvas.addEventListener('pointerdown',event=>{this.held=true;this.canvas.setPointerCapture?.(event.pointerId);at(event);},opts);
    this.canvas.addEventListener('pointermove',event=>{if(this.held&&event.buttons)at(event);},opts);
    for(const name of ['pointerup','pointercancel'])this.canvas.addEventListener(name,()=>this.held=false,opts);
  }
  // Other curves on the same paper, so nothing blinks when a study answers.
  draws(spec){
    this.spec=spec;this.hover=-1;this.painted=false;
    this.node.querySelector('figcaption b').textContent=spec.title;
    this.node.querySelector('.am-legend').innerHTML=spec.series.length>1?spec.series.map(key).join(''):'';
    this.ask();
  }
  draw(){super.draw();if(this.time!==undefined)this.clock(this.time);}
  clock(time){
    this.time=time;
    if(!this.x||!this.frameBox||time==null){this.head.hidden=true;return;}
    const {top,bottom}=this.frameBox;
    this.head.hidden=false;
    this.head.style.cssText=`top:${top}px;height:${bottom-top}px;transform:translateX(${this.x(time).toFixed(1)}px)`;
  }
}

// A row label with its values, in tables that say what is measured, the numbers and the unit.
export const table=(head,rows)=>`<table class="fd-table"><thead><tr>${head.map((name,i)=>`<th${i&&i<head.length-1?' class="fd-n"':''}>${name}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(row=>`<tr><th scope="row">${row[0]}</th>${row.slice(1).map((value,i)=>`<td${i<row.length-2?' class="fd-n"':''}>${value}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
