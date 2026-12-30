// What an aircraft does at a vertiport, from the air to the air again, in the order it happens (도착, 주기장, 출발): a bar
// that shows how long each part takes against the whole turn, and under it a row for each figure. A number typed in a row
// is the figure the run uses; nothing here computes a schedule. Shared by both design pages (design_page.js).
const NS='http://www.w3.org/2000/svg';
const GROUPS=['도착','주기장','출발'];

export function spell(seconds){
  if(!Number.isFinite(seconds))return '—';
  const s=Math.round(seconds);
  if(s<60)return `${s}초`;
  const m=Math.floor(s/60),r=s%60;
  return r?`${m}분 ${r}초`:`${m}분`;
}

// items: [{key, group (도착, 주기장, 출발), kind (air, pad, ground, stand, charge, wait, landing, takeoff), label, value, unit, min,
//   max, step, seconds (its share of the bar, or null), onChange(value), rename(text) to let the name be typed, remove() for a step
//   that can go, charger {on, onChange}, choice [{id, label}] instead of a number, blank (what an empty box means), fixed (a value
//   that follows from others), tip}]
export function turnaroundFlow(page,{title='턴어라운드',items,onAdd=null,addDisabled=false}){
  const h=page.h.bind(page),timed=items.filter(item=>Number.isFinite(item.seconds)&&item.seconds>0);
  const total=timed.reduce((sum,item)=>sum+item.seconds,0);
  // Each part as wide as its share of the turn, never so thin it cannot be seen.
  const bar=h('div',{class:'tf-bar',role:'img','aria-label':`${title} ${spell(total)}: `+timed.map(item=>`${item.label} ${spell(item.seconds)}`).join(', ')},
    ...timed.map(item=>h('span',{class:'tf-bar__part',dataset:{kind:item.kind},style:`flex-grow:${Math.max(item.seconds,total*.02)}`,title:`${item.label} ${spell(item.seconds)}`})));
  const small=(icon,label,press,pressed)=>h('button',{type:'button',class:'adt-btn adt-btn--bare adt-btn--s adt-icon-btn',title:label,'aria-label':label,
    'aria-pressed':pressed===undefined?null:String(pressed),onclick:press},page.icon(icon,16));
  const row=item=>{
    const name=item.rename?h('input',{type:'text',class:'tf-row__name',value:item.label,maxLength:30,'aria-label':`${item.label} 이름`,
      onchange:event=>{const text=event.target.value.trim();if(text)item.rename(text);else event.target.value=item.label;}}):h('span',{class:'tf-row__label',text:item.label});
    const control=item.fixed!==undefined?h('b',{class:'tf-row__fixed',text:item.fixed}):item.choice?choose(h,item):page.numberBox(item);
    return h('li',{class:'tf-row',dataset:{kind:item.kind,key:item.key},title:item.tip},name,
      item.charger?small('bolt',item.charger.on?'충전 있음':'충전 없음',()=>item.charger.onChange(!item.charger.on),item.charger.on):null,
      item.remove?small('close',`${item.label} 빼기`,item.remove):null,control);
  };
  const groups=GROUPS.map(group=>{
    const own=items.filter(item=>item.group===group);if(!own.length)return null;
    const seconds=own.reduce((sum,item)=>sum+(Number.isFinite(item.seconds)?item.seconds:0),0);
    const add=group==='주기장'&&onAdd?h('button',{type:'button',class:'adt-btn adt-btn--soft adt-btn--s tf-add',disabled:addDisabled,onclick:onAdd},page.icon('plus',16),h('span',{text:'단계 추가'})):null;
    return h('div',{class:'tf-group',dataset:{group}},h('h4',{},h('span',{text:group}),seconds?h('small',{text:spell(seconds)}):null),h('ol',{},...own.map(row)),add);
  });
  return page.part(title,spell(total),bar,...groups);
}
// A row that picks one of a few ways (도착 혼잡: 공중 대기, 출발 전 대기).
function choose(h,item){
  const select=h('select',{class:'adt-select','aria-label':item.label},...item.choice.map(o=>h('option',{value:o.id,text:o.label})));
  select.value=item.value;select.onchange=()=>item.onChange(select.value);
  return select;
}

// ---- the deck, small --------------------------------------------------------------------------------------------
// sketch: {bounds_m:[x0,y0,x1,y1], d_m, fatos:[[x,y]], stands:[[x,y]], links:[[ax,ay,bx,by]]} in the deck's metres
// (the server's preset sketch, or sketchOf a design). North up.
export function sketchOf(design){
  const at=new Map([...design.fatos,...design.stands,...design.nodes].map(p=>[p.id,p]));
  const d=design.vehicle_d_m,pads=[...design.fatos.map(f=>[f.x,f.y,d*.75+d*.3]),...design.stands.map(s=>[s.x,s.y,d*.6])];
  const xs=pads.flatMap(([x,,r])=>[x-r,x+r]),ys=pads.flatMap(([,y,r])=>[y-r,y+r]);
  const bounds=xs.length?[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)]:[-30,-30,30,30];
  return {bounds_m:bounds,d_m:d,fatos:design.fatos.map(f=>[f.x,f.y]),stands:design.stands.map(s=>[s.x,s.y]),
    links:design.links.filter(l=>at.has(l.from)&&at.has(l.to)).map(l=>[at.get(l.from).x,at.get(l.from).y,at.get(l.to).x,at.get(l.to).y]),
    ids:design.stands.map(s=>s.id)};
}

export function deckSketch(doc,sketch,{label,parked=null,onStand=null}={}){
  const el=(tag,attrs={},text)=>{const node=doc.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))node.setAttribute(k,String(v));if(text!=null)node.textContent=text;return node;};
  const [x0,y0,x1,y1]=sketch.bounds_m,pad=Math.max(x1-x0,y1-y0)*.04,d=sketch.d_m;
  const svg=el('svg',{class:'tf-deck',viewBox:[x0-pad,-(y1+pad),x1-x0+2*pad,y1-y0+2*pad].join(' '),role:'img','aria-label':label??'버티포트 배치'});
  svg.append(el('rect',{class:'tf-deck__apron',x:x0-pad*.5,y:-(y1+pad*.5),width:x1-x0+pad,height:y1-y0+pad,rx:pad*.6}));
  for(const [ax,ay,bx,by] of sketch.links)svg.append(el('line',{class:'tf-deck__taxi',x1:ax,y1:-ay,x2:bx,y2:-by,'stroke-width':Math.max(1,d*.32)}));
  for(const [x,y] of sketch.fatos)svg.append(el('circle',{class:'tf-deck__fato',cx:x,cy:-y,r:d*.75}),
    el('text',{class:'tf-deck__mark',x,y:-y,'font-size':d*.9},'F'));
  sketch.stands.forEach(([x,y],index)=>{
    const id=sketch.ids?.[index],on=Boolean(parked&&id&&parked.has(id));
    const group=el('g',{class:'tf-deck__stand',...(on?{'data-parked':''}:{}),...(onStand?{tabindex:0,role:'button','aria-pressed':String(on),
      'aria-label':`${id} ${on?'주기됨':'비어 있음'}`}:{})});
    group.append(el('circle',{cx:x,cy:-y,r:d*.6}),el('title',{},id?`${id} ${on?'주기됨':'비어 있음'}`:'주기장'));
    // A parked stand shows the aircraft on it; an empty one its name, where a press would put one.
    if(on)group.append(el('path',{class:'tf-deck__craft',d:craft(x,-y,d*.42)}));
    else if(id&&onStand)group.append(el('text',{class:'tf-deck__id',x,y:-y,'font-size':d*.36},id));
    if(onStand){
      group.addEventListener('click',()=>onStand(id));
      group.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();onStand(id);}});
    }
    svg.append(group);
  });
  return svg;
}

// A small aircraft seen from above: four rotor discs on a cross, the way the stands draw a parked air taxi.
function craft(cx,cy,r){
  const arm=r*.62,disc=r*.34,body=r*.22;
  const circle=(x,y,s)=>`M${x-s} ${y}a${s} ${s} 0 1 0 ${2*s} 0a${s} ${s} 0 1 0 ${-2*s} 0Z`;
  return [circle(cx-arm,cy-arm,disc),circle(cx+arm,cy-arm,disc),circle(cx-arm,cy+arm,disc),circle(cx+arm,cy+arm,disc),
    `M${cx-body} ${cy-r*.9}h${2*body}v${r*1.8}h${-2*body}Z`,`M${cx-arm} ${cy-arm*.12}h${2*arm}v${arm*.24}h${-2*arm}Z`].join('');
}

// ---- how far the deck makes an aircraft taxi ----------------------------------------------------------------------
// Mean shortest taxi path, landing pad to stand and stand to departure pad, over the drawn links (a path never runs
// through another pad, one-way links one way), as the analysis finds them. Metres; null where nothing connects.
export function taxiLengths(design){
  const at=new Map([...design.fatos.map(p=>[p.id,p]),...design.stands.map(p=>[p.id,p]),...design.nodes.map(p=>[p.id,p])]);
  const ends=new Set([...design.fatos,...design.stands].map(p=>p.id)),out=new Map([...at.keys()].map(id=>[id,[]]));
  for(const l of design.links){
    const a=at.get(l.from),b=at.get(l.to);if(!a||!b)continue;
    const length=Math.hypot(b.x-a.x,b.y-a.y);
    out.get(l.from).push([l.to,length]);if(l.direction!=='forward')out.get(l.to).push([l.from,length]);
  }
  const reach=start=>{
    const best=new Map([[start,0]]),queue=[[0,start]];
    while(queue.length){
      queue.sort((p,q)=>p[0]-q[0]);
      const [distance,here]=queue.shift();
      if(distance>(best.get(here)??Infinity))continue;
      if(here!==start&&ends.has(here))continue;
      for(const [next,length] of out.get(here)??[]){
        const value=distance+length;
        if(value<(best.get(next)??Infinity)-1e-9){best.set(next,value);queue.push([value,next]);}
      }
    }
    return best;
  };
  const mean=values=>values.length?values.reduce((s,v)=>s+v,0)/values.length:null;
  const inbound=[],outbound=[];
  for(const fato of design.fatos)if(fato.role!=='takeoff'){const from=reach(fato.id);for(const s of design.stands)if(from.has(s.id))inbound.push(from.get(s.id));}
  for(const s of design.stands){const from=reach(s.id);for(const fato of design.fatos)if(fato.role!=='landing'&&from.has(fato.id))outbound.push(from.get(fato.id));}
  return {in_m:mean(inbound),out_m:mean(outbound)};
}
