import {bearing,delta,distance,along} from './floor.js';

const radians = d=>Math.atan2(Math.sin(d),Math.cos(d));

export function destination(floor,user,selected) {
  let items;
  if(user.level)items=floor.lifts.map(l=>({name:l.gate,at:l.exit}));
  else if(user.cleared)items=floor.lifts.map(l=>({name:l.gate,at:l.threshold}));
  else items=floor.lanes.map(l=>({name:l.id,at:l.check}));
  const sorted=items.map(item=>({...item,away:distance(item.at,user.at),
    angle:radians(bearing(delta(item.at,user.at))-user.yaw)})).sort((a,b)=>a.away-b.away);
  return sorted.find(t=>t.name===selected)??sorted[0];
}

// A bank of lifts can be only a few pixels apart on a phone. Keep the real stops
// where they are and offset just the text, with a leader back to each doorway.
export function labelPositions(pins,w,h,r,avoid) {
  const result=[],dx=2*r+4,dy=r*1.68+4;
  const slots=[];
  for(let i=-3;i<=3;i++)for(let j=-3;j<=3;j++)slots.push([i*dx,j*dy]);
  slots.sort(([x,y],[a,b])=>x*x+y*y-a*a-b*b);
  for(const pin of pins) {
    let best=Infinity,choice;
    for(const [a,b] of slots) {
      const x=Math.max(r+1,Math.min(w-r-2,pin.x+a)),y=Math.max(r,Math.min(h-r,pin.y+b));
      let score=Math.hypot(pin.x-x,pin.y-y);
      if(score>best)continue;
      if(avoid&&Math.abs(avoid[0]-x)<r+8&&Math.abs(avoid[1]-y)<r+8)score+=w+h;
      for(const p of result){
        if(Math.abs(p.x-x)<dx-.1&&Math.abs(p.y-y)<dy-.1)score+=w+h;
      }
      for(const p of pins){
        if(p!==pin&&Math.abs(p.x-x)<r+1&&Math.abs(p.y-y)<r)score+=r;
      }
      if(score>=best)continue;
      best=score;
      choice={x,y,at:[pin.x,pin.y],name:pin.name};
      if(!best)break;
    }
    result.push(choice);
  }
  return result;
}

/** A plan in the entrance's frame. All geometry, seats and people share one projection. */
export class WalkMap {
  constructor(canvas,floor) {
    this.canvas=canvas;
    this.floor=floor;
    this.ink=canvas.getContext('2d');
    const css=getComputedStyle(canvas);
    const read=name=>css.getPropertyValue('--adt-color-'+name).trim();
    this.color={line:read('border-strong'),solid:read('surface-pressed'),text:read('text-2'),now:read('accent'),
      target:read('status-caution'),people:read('status-ok'),bg:read('surface-overlay-solid')};
  }
  draw(user,people,target,expanded,selected) {
    const {ink:ctx,floor:f,color:c,canvas}=this;
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!(w&&h&&ctx))return;
    const dpr=Math.min(2,window.devicePixelRatio||1);
    if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
    }
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,w,h);
    const ring=user.level?f.deck:f.t.outline_m;
    const frame=ring.map(f.local),xs=frame.map(p=>p[0]),ys=frame.map(p=>p[1]);
    const whole=expanded||user.cleared;
    const bounds=whole?[Math.min(...xs),Math.max(...xs),Math.min(...ys),Math.max(...ys)]:
      [-f.half-1,f.half+1,f.back-1,f.line+6];
    const [left,right,low,high]=bounds,scale=Math.min((w-18)/(right-left),(h-12)/(high-low));
    const point=p=>{
      const [x,y]=f.local(p);
      return [w/2+(x-(left+right)/2)*scale,h/2-(y-(low+high)/2)*scale];
    };
    const shape=(points,fill,stroke)=>{
      ctx.beginPath();
      points.forEach(([x,y],i)=>{if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);});
      ctx.closePath();
      if(fill){ctx.fillStyle=fill;ctx.fill();}
      if(stroke){ctx.strokeStyle=stroke;ctx.stroke();}
    };
    if(whole)shape(ring.map(point),null,c.line);
    if(!user.level)shape(f.plan.entry.outline_m.map(point),c.solid,c.line);
    for(const box of user.level?f.exterior:f.blocks){
      const centre=point(box.center),margin=(box.x+box.y)*scale;
      if(centre[0]<-margin||centre[1]<-margin||centre[0]>w+margin||centre[1]>h+margin)continue;
      const corners=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,y])=>point(along(box.center,box.f,x*box.x,y*box.y)));
      shape(corners,c.solid,expanded?c.line:null);
    }
    if(target?.path?.length){
      const [x,y]=point(user.at);
      ctx.beginPath();ctx.moveTo(x,y);
      for(const p of target.path)ctx.lineTo(...point(p));
      ctx.strokeStyle=c.target;ctx.lineWidth=expanded?2:1.25;
      ctx.setLineDash(expanded?[5,4]:[3,2]);ctx.stroke();ctx.setLineDash([]);ctx.lineWidth=1;
    }
    ctx.font='600 '+(expanded?13:11)+'px Inter, Segoe UI, Malgun Gothic, sans-serif';
    ctx.textAlign='center';ctx.textBaseline='middle';
    const pins=[];
    const pin=(at,name)=>{
      const [x,y]=point(at);
      pins.push({x,y,name});
    };
    if(whole)for(const l of f.lifts)pin(user.level?l.exit:l.threshold,l.gate);
    if(!user.level&&(!user.cleared||expanded)){
      for(const l of f.lanes)pin(l.arch,l.id);
    }
    const r=expanded?13:8;
    const key=[user.level,user.cleared,expanded,w,h].join();
    const origin=point(user.at);
    if(key!==this.labelKey||distance(this.lastAt,origin)>r){
      this.pins=labelPositions(pins,w,h,r,origin);
      this.labelKey=key;this.lastAt=origin;
    }
    for(const {x,y,at,name} of this.pins) {
      if(Math.hypot(x-at[0],y-at[1])<=r)continue;
      ctx.strokeStyle=name===target?.name?c.target:c.text;
      ctx.beginPath();ctx.moveTo(...at);ctx.lineTo(x,y);ctx.stroke();
      ctx.fillStyle=ctx.strokeStyle;ctx.beginPath();ctx.arc(...at,2,0,Math.PI*2);ctx.fill();
    }
    for(const {x,y,name} of this.pins) {
      const current=name===target?.name;
      ctx.fillStyle=current?c.target:c.bg;
      ctx.strokeStyle=current?c.target:c.line;
      ctx.beginPath();ctx.roundRect(x-r,y-r*.84,2*r+1,r*1.68,3);ctx.fill();ctx.stroke();
      ctx.fillStyle=current?c.bg:c.text;
      ctx.fillText(name,x,y+1,2*r-1);
    }
    if(!user.level){
      ctx.fillStyle=c.people;
      for(const p of people){
        const [x,y]=point(p.at);
        const followed=selected&&p.flight===selected&&!p.inbound;
        ctx.beginPath();ctx.arc(x,y,expanded||!whole?2.45:1.32,0,Math.PI*2);ctx.fill();
        if(followed){
          ctx.strokeStyle=c.target;ctx.lineWidth=1.5;
          ctx.beginPath();ctx.arc(x,y,expanded?5:3.5,0,Math.PI*2);ctx.stroke();
        }
      }
    }
    const [x,y]=point(user.at);
    ctx.save();ctx.translate(x,y);ctx.rotate(user.yaw-bearing(f.f));
    ctx.globalAlpha=.21;ctx.fillStyle=c.now;ctx.beginPath();
    ctx.moveTo(0,0);ctx.arc(0,0,expanded?52:26,-2.18,-.96);ctx.fill();ctx.globalAlpha=1;
    ctx.lineWidth=1.6;shape([[0,-9],[6,6],[0,3],[-6,6]],c.now,c.bg);
    ctx.restore();
  }
  pick(event) {
    const bounds=this.canvas.getBoundingClientRect();
    let nearest=19,match;
    for(const p of this.pins??[]){
      const d=Math.hypot(p.x+bounds.left-event.clientX,p.y+bounds.top-event.clientY);
      if(d<nearest){nearest=d;match=p.name;}
    }
    return match;
  }
}
