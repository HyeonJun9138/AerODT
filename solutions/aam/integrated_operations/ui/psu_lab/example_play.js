// A small looping picture of one situation and what the chosen action does about
// it: the flight in question (blue), what is in its way (grey), and the same few
// seconds played with the action applied. It is a schematic, not the day's data:
// its job is to make "if I write this, that happens" visible at a glance.
const NS='http://www.w3.org/2000/svg';
const S=[44,96],W=[150,96],C=[258,96],E=[376,96];
// Leaving a vertiport: the stand, its FATO above, a second FATO below, one way out.
const STAND=[44,100],PAD=[130,64],PAD2=[130,136],OUT=[376,64];
// For each situation: the flight's way, the moment it meets trouble if nothing is done (0..1 of the loop),
// what is in the way, where it would wait in the air, and the other way round. A place with `only` is drawn for that
// action alone.
export const SCENES=Object.freeze({
  departure_fato:{path:[STAND,PAD,OUT],meet:.16,hold:null,other:{kind:'pad',at:PAD,until:.34,leaves:[PAD,OUT]},alt:[STAND,PAD2,[220,136],[290,64],OUT],
    places:[{at:PAD,label:'FATO',pad:true},{at:PAD2,label:'다른 FATO',pad:true},{at:STAND,label:'주기장',stand:true}]},
  arrival_entry:{path:[S,W,C,E],meet:.65,hold:null,other:{kind:'lead',path:[W,C,E],from:.03,to:.65},
    places:[{at:S,label:'출발 주기장',stand:true},{at:E,label:'도착 FATO',pad:true},{at:C,label:'입항점',fix:true}]},
  in_trail:{path:[S,W,C,E],meet:.44,hold:1,other:{kind:'lead',path:[W,C,E],from:.08,to:.8},alt:[S,W,[204,44],[318,44],E],
    places:[{at:S,label:'출발지',pad:true},{at:E,label:'도착지',pad:true},{at:W,label:'앞 지점',fix:true}]},
  crossing:{path:[S,W,C,E],meet:.44,hold:1,other:{kind:'cross',path:[[258,18],[258,146]],from:.14,to:.63},alt:[S,W,[204,44],[318,44],E],
    places:[{at:S,label:'출발지',pad:true},{at:E,label:'도착지',pad:true},{at:W,label:'앞 지점',fix:true},{at:C,label:'교차점',fix:true}]},
  arrival_fato:{path:[S,W,C,E],meet:.64,hold:2,other:{kind:'pad',at:E,until:.86},alt:[S,W,C,[376,44]],divert:[S,W,[204,40],[150,22]],
    places:[{at:S,label:'출발지',pad:true},{at:E,label:'착륙 FATO',pad:true},{at:[376,44],label:'다른 FATO',pad:true,only:'other_fato'},{at:C,label:'입항점',fix:true},{at:[150,22],label:'다른 버티포트',pad:true,only:'divert'}]},
  no_stand:{path:[S,W,C,E],meet:.64,hold:2,other:{kind:'stands',at:E,until:.86},divert:[S,W,[204,40],[150,22]],
    places:[{at:S,label:'출발지',pad:true},{at:E,label:'FATO',pad:true},{at:C,label:'입항점',fix:true},{at:[150,22],label:'다른 버티포트',pad:true,only:'divert'}]},
  late:{path:[S,W,C,E],meet:.1,hold:null,other:{kind:'clock'},places:[{at:S,label:'출발지',pad:true},{at:E,label:'도착지',pad:true}]},
});
// The word over the aircraft that is in the way.
const OTHER=Object.freeze({lead:'앞 기체',cross:'교차 기체',pad:'사용 중'});
const lengths=points=>points.slice(1).map((p,i)=>Math.hypot(p[0]-points[i][0],p[1]-points[i][1]));
// A point a fraction of the way along a polyline, with the heading there.
export function along(points,fraction){
  const parts=lengths(points),total=parts.reduce((sum,n)=>sum+n,0);
  let left=Math.max(0,Math.min(1,fraction))*total;
  for(let i=0;i<parts.length;i++){
    if(left<=parts[i]||i===parts.length-1){
      const f=parts[i]?Math.min(1,left/parts[i]):0,a=points[i],b=points[i+1];
      return {x:a[0]+(b[0]-a[0])*f,y:a[1]+(b[1]-a[1])*f,heading:Math.atan2(b[0]-a[0],-(b[1]-a[1]))*180/Math.PI};
    }
    left-=parts[i];
  }
  return {x:points[0][0],y:points[0][1],heading:90};
}
// Where the flight is at moment t (0..1 of the loop) once `action` is applied.
// Returns {x, y, heading, state, gone?, lifted?} with state one of
// waiting | moving | holding | slowed | cancelled.
export function flightAt(scene,action,t){
  const start=.08,span=.56,travel=(path,from,to)=>({...along(path,(t-from)/(to-from)),state:t<from?'waiting':'moving',gone:t>=to});
  if(action==='cancel')return {...along(scene.path,0),state:'cancelled'};
  if(action==='ground_wait'||action==='carry_on')return travel(scene.path,start+.24,start+.24+span);
  if(action==='wait_on_fato'){
    if(t<start+span)return travel(scene.path,start,start+span);
    return {...along(scene.path,1),state:'fato_wait',gone:t>=.94};
  }
  // At full speed to the second point, slower from there: the distance to the one ahead stays.
  if(action==='slow_down'){
    const parts=lengths(scene.path),share=parts[0]/parts.reduce((sum,n)=>sum+n,0),turn=start+span*share;
    if(t<turn)return travel(scene.path,start,start+span);
    return {...along(scene.path,share+(1-share)*(t-turn)/(1-turn)),state:'slowed',gone:t>=1};
  }
  if(action==='reroute'||action==='other_fato')return travel(scene.alt??scene.path,start,start+span+.04);
  if(action==='divert')return travel(scene.divert??scene.alt??scene.path,start,start+span);
  if(action==='change_level')return {...travel(scene.path,start,start+span),lifted:true};
  if(action==='air_hold'&&scene.hold!==null){
    const parts=lengths(scene.path),total=parts.reduce((sum,n)=>sum+n,0),share=parts.slice(0,scene.hold).reduce((sum,n)=>sum+n,0)/total;
    const reach=start+span*share,wait=.24;
    if(t<reach)return travel(scene.path,start,start+span);
    if(t<reach+wait){
      const at=along(scene.path,share),turn=(t-reach)/wait*Math.PI*2;
      return {x:at.x+Math.sin(turn)*11,y:at.y-11+Math.cos(turn)*11,heading:at.heading+turn*180/Math.PI+90,state:'holding'};
    }
    return {...along(scene.path,share+(t-reach-wait)/span),state:'moving',gone:t>=reach+wait+span*(1-share)};
  }
  // Nothing done: it flies straight into the trouble.
  return {...travel(scene.path,start,start+span),clash:Math.abs(t-scene.meet)<.07};
}
// What is in the way at moment t: {kind, x?, y?, heading?, busy?}.
export function otherAt(scene,t){
  const o=scene.other;
  if(o.kind==='lead'||o.kind==='cross')return {kind:o.kind,...along(o.path,(t-o.from)/(o.to-o.from)),shown:t>=o.from&&t<=o.to};
  if(o.kind==='pad'){
    if(o.leaves&&t>=o.until)return {kind:'lead',...along(o.leaves,(t-o.until)/.5),shown:t<o.until+.5,busy:false};
    return {kind:'pad',x:o.at[0],y:o.at[1],heading:0,shown:t<o.until,busy:t<o.until};
  }
  if(o.kind==='stands')return {kind:'stands',x:o.at[0],y:o.at[1],busy:t<o.until,shown:true};
  return {kind:'clock',shown:true};
}

export class ExamplePlay{
  constructor({document=globalThis.document,window:win=globalThis.window,host,loopMs=6500}){
    Object.assign(this,{document,window:win,host,loopMs});
    this.scene=null;this.action=null;this.frame=null;this.started=0;
    this.still=win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches??false;
    this.svg=document.createElementNS(NS,'svg');this.svg.setAttribute('class','pl-example__svg');this.svg.setAttribute('viewBox','0 0 420 156');
    this.svg.setAttribute('role','img');
    this.base=document.createElementNS(NS,'g');this.live=document.createElementNS(NS,'g');this.svg.append(this.base,this.live);
    host.append(this.svg);
  }
  el(tag,attrs={},text){
    const node=this.document.createElementNS(NS,tag);
    for(const [name,value] of Object.entries(attrs))if(value!==undefined&&value!==null)node.setAttribute(name,String(value));
    if(text!==undefined)node.textContent=text;
    return node;
  }
  // `label` is the action's name; the picture restarts so the change is seen from the beginning.
  set(situation,action,label=''){
    const scene=SCENES[situation];if(!scene)return;
    const changed=this.scene!==scene||this.action!==action;
    this.scene=scene;this.action=action;this.label=label;
    this.svg.setAttribute('aria-label',`예시: ${label}`);
    const el=(t,a,x)=>this.el(t,a,x),d=points=>points.map((p,i)=>`${i?'L':'M'}${p[0]} ${p[1]}`).join(''),nodes=[];
    const places=scene.places.filter(place=>!place.only||place.only===action);
    const way=action==='divert'?scene.divert:action==='reroute'||action==='other_fato'?scene.alt:null;
    nodes.push(el('path',{class:'pl-ex-way',d:d(scene.path)}));
    if(way)nodes.push(el('path',{class:'pl-ex-way pl-ex-way--alt',d:d(way)}));
    if(scene.other.kind==='cross')nodes.push(el('path',{class:'pl-ex-way pl-ex-way--other',d:d(scene.other.path)}));
    for(const place of places){
      const [x,y]=place.at;
      nodes.push(place.fix?el('circle',{class:'pl-ex-fix',cx:x,cy:y,r:3.5}):el('rect',{class:place.stand?'pl-ex-stand':'pl-ex-pad',x:x-9,y:y-9,width:18,height:18,rx:3}),
        // A name under its place stands clear of the square and of the ring drawn round a busy pad.
        el('text',{class:'pl-ex-name',x,y:y+(y<60?-14:25)},place.label));
    }
    this.base.replaceChildren(...nodes);
    // The box keeps its size and stands with its middle on what is drawn.
    const ys=[...places.flatMap(({at:[,y]})=>[y-(y<60?26:14),y+(y<60?12:29)]),...(way??[]).map(([,y])=>y),...(scene.other.kind==='stands'?[E[1]+64]:[])];
    this.svg.setAttribute('viewBox',`0 ${Math.round((Math.min(...ys)+Math.max(...ys))/2-78)} 420 156`);
    if(changed)this.started=0;
    if(this.still){this.draw(.55);return;}
    if(this.frame==null)this.tick();
  }
  tick(){
    const raf=this.window?.requestAnimationFrame?.bind(this.window);if(!raf)return;
    this.frame=raf(now=>{
      this.frame=null;if(!this.scene||!this.svg.isConnected)return;
      if(!this.started)this.started=now;
      this.draw(((now-this.started)%this.loopMs)/this.loopMs);this.tick();
    });
  }
  draw(t){
    const el=(a,b,c)=>this.el(a,b,c),scene=this.scene,nodes=[],plane='M0 -7L4.6 6L0 3.4L-4.6 6Z';
    const other=otherAt(scene,t),mine=flightAt(scene,this.action,t);
    if(other.kind==='clock'){
      const late=Math.min(1,t/.32);
      nodes.push(el('rect',{class:'pl-ex-bar',x:30,y:124,width:120,height:6,rx:3}),el('rect',{class:'pl-ex-bar pl-ex-bar--late',x:30,y:124,width:120*late,height:6,rx:3}),
        el('text',{class:'pl-ex-name',x:90,y:146},'지연 기준 초과'));
    }else if(other.kind==='stands'){
      for(let i=0;i<3;i++)nodes.push(el('rect',{class:'pl-ex-stand','data-busy':other.busy||i<2||undefined,x:other.x-30+i*22,y:other.y+30,width:16,height:16,rx:2}));
      nodes.push(el('text',{class:'pl-ex-name',x:other.x-8,y:other.y+60},other.busy?'주기장 꽉 참':'자리 남'));
    }else if(other.shown){
      if(other.kind==='pad')nodes.push(el('circle',{class:'pl-ex-busy',cx:other.x,cy:other.y,r:12.5}));
      nodes.push(el('path',{class:'pl-ex-other',d:plane,transform:`translate(${other.x} ${other.y}) rotate(${other.heading??0})`}));
    }
    if(other.shown&&OTHER[other.kind])nodes.push(other.kind==='cross'?el('text',{class:'pl-ex-name pl-ex-name--beside',x:other.x+12,y:other.y+4},OTHER.cross):el('text',{class:'pl-ex-name',x:other.x,y:other.y-(other.kind==='pad'?18:13)},OTHER[other.kind]));
    if(mine.clash)nodes.push(el('circle',{class:'pl-ex-clash',cx:mine.x,cy:mine.y,r:13}));
    if(!mine.gone){
      const lift=mine.lifted?-13:0;
      if(mine.lifted)nodes.push(el('line',{class:'pl-ex-lift',x1:mine.x,y1:mine.y,x2:mine.x,y2:mine.y+lift}),el('text',{class:'pl-ex-tag',x:mine.x,y:mine.y+lift-10},'다른 고도'));
      nodes.push(el('path',{class:'pl-ex-mine','data-state':mine.state,d:plane,transform:`translate(${mine.x} ${mine.y+lift}) rotate(${mine.heading})`}));
      const word={waiting:'대기',holding:'공중 대기',fato_wait:'접지 후 FATO 대기',slowed:'감속',cancelled:'결항'}[mine.state];
      if(word&&!mine.lifted)nodes.push(el('text',{class:'pl-ex-tag','data-state':mine.state,x:mine.x,y:mine.y-13},word));
    }
    this.live.replaceChildren(...nodes);
  }
  pause(){if(this.frame!=null)this.window?.cancelAnimationFrame?.(this.frame);this.frame=null;this.started=0;}
  destroy(){this.pause();this.scene=null;this.svg.remove();}
}
