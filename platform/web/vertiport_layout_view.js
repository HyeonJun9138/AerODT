// Saved layout geometry -> interactive SVG. Metres are never re-designed here.
import {buildSvg} from './dom_builder.js';
import {STATUS,RESOURCE_NAMES,resourceState} from './vertiport_operations.js';
import {groundRoutes,routeMovements,flowDelay,FLOW_PERIOD_MS} from './vertiport_ground_routes.js';
function designAxes(layout){
  const angle=(Number(layout.frame?.heading_deg)||0)*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
  return ([x,y])=>[x*c-y*s,x*s+y*c];
}
// The SVG shares the deck's upright axes. Only the pins need to follow the
// live renderer between occupancy polls. A detached diagram stops on its own.
function drawCarriers(svg,s,layout,plan,units,control,font,badges){
  const project=designAxes(layout);
  const xy=point=>{const [x,y]=project(point);return [x,-y];};
  const heading=layout.frame?.heading_deg??0;
  const valid=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite);
  const pads=plan.resources.filter(r=>r.center_m).map(r=>[r.center_m[0],-r.center_m[1],r.radius_m??2]);
  const lanes=plan.resources.filter(r=>r.kind==='taxiway'&&r.points_m).flatMap(r=>
    r.points_m.slice(1).map(([x,y],j)=>[r.points_m[j][0],-r.points_m[j][1],x,-y]));
  const layer=s('g',{class:'vp-carrier-layer'});
  const offsets=[[0,-2.45],[0,2.45],[3.55,0],[-3.55,0]];
  for(const dx of [-1.6,1.6])for(const dy of [-2.5,2.5,-4,4])offsets.push([dx,dy]);
  for(const dx of [-6.5,-5,-3.2,0,3.2,5,6.5])for(const dy of [-5,-3.4,-1.95,1.95,3.4,5])offsets.push([dx,dy]);
  const pins=[];
  for(const unit of units){
    if(!valid(unit.position_m))continue;
    const id=unit.equipment,label=id.split('-').at(-1),selected=id===control?.selected;
    const title=label+' '+(selected?'추적 중':'추적');
    if(valid(unit.home_m)&&unit.phase!=='parked'){
      const [x,y]=xy(unit.home_m);
      layer.append(s('g',{class:'vp-home-bay',transform:`translate(${x} ${y}) scale(${font})`},
        s('title',{text:label+' 주기 위치'}),
        s('rect',{x:-.62,y:-.62,width:1.24,height:1.24,rx:.2}),
        s('text',{x:0,y:.035,'font-size':.86,'text-anchor':'middle','dominant-baseline':'central',text:'P'})));
      pads.push([x,y,font*.65]);
    }
    const line=s('path',{class:'vp-carrier-course','vector-effect':'non-scaling-stroke'});
    const pin=s('g',{class:'vp-carrier-pin','data-equipment':id,'aria-label':title,
      'aria-pressed':String(selected),role:control?'button':'img',tabindex:control?'0':undefined,
      onclick:event=>control?.pick(unit,event),onkeydown:event=>{
        if(control&&(event.key==='Enter'||event.key===' ')){event.preventDefault();control.pick(unit,event);}
      }},s('title',{text:title}));
    const link=s('path',{class:'vp-carrier-link','vector-effect':'non-scaling-stroke'});
    const dot=s('circle',{class:'vp-carrier-dot',r:font*.38});
    const badge=s('g',{class:'vp-carrier-badge'},
      s('rect',{x:-2.05,y:-.85,width:4.1,height:1.7,rx:.42}),
      s('path',{class:'vp-pin-symbol',d:'M-1.6 -.32v.64h.6v-.64'}),
      s('text',{x:.49,y:.04,'font-size':1,'dominant-baseline':'central','text-anchor':'middle',text:label}));
    const arrow=s('path',{class:'vp-carrier-nose',d:'M0 -.8 L.38 -.25 L-.38 -.25 Z'});
    pin.append(link,dot,arrow,badge);
    layer.append(line);
    pins.push({unit,pin,line,link,dot,badge,arrow,path:(unit.remaining_m??[]).filter(valid).map(xy)});
  }
  for(const p of pins)layer.append(p.pin);
  svg.append(layer);
  let previous='';
  function place(){
    const samples=pins.map(({unit})=>control?.locate?.(unit)??unit);
    const stamp=samples.map(p=>[...p.position_m,p.heading_deg,p.phase].join('/')).join('|');
    if(stamp===previous)return;
    previous=stamp;
    const placed=[];
    for(const [i,{unit,pin,line,link,dot,badge,arrow,path}] of pins.entries()){
      const pose=samples[i],[x,y]=xy(pose.position_m);
      const parked=pose.phase==='parked';
      const moving=['approach','clear','loaded'].includes(pose.phase);
      const onPad=pads.find(([a,b,r])=>Math.hypot(x-a,y-b)<r*.75);
      pin.setAttribute('data-phase',pose.phase);
      pin.setAttribute('transform',`translate(${x} ${y})`);
      // Leave a gate or pad number legible during docking.
      dot.setAttribute('r',onPad?onPad[2]+font*.15:font*.38);
      dot.setAttribute('data-ring',String(!!onPad));
      arrow.setAttribute('visibility',moving&&!onPad?'visible':'hidden');
      let bearing=(pose.heading_deg??0)-heading;
      // Clip at the nearest segment in the reported direction of travel.
      if(!parked&&path.length&&pose.phase===unit.phase){
        let from=0,best=Infinity;
        const start=xy(unit.position_m);
        for(let j=0;j<path.length;j++){
          const [a,b]=j?path[j-1]:start,dx=path[j][0]-a,dy=path[j][1]-b;
          const t=Math.min(1,Math.max(0,((x-a)*dx+(y-b)*dy)/(dx*dx+dy*dy||1)));
          const d=Math.hypot(a+t*dx-x,b+t*dy-y);
          if(d<best){best=d;from=j;}
        }
        line.setAttribute('d','M'+[[x,y],...path.slice(from)].map(p=>p.join(',')).join(' '));
        const toward=path.slice(from).find(([a,b])=>Math.hypot(a-x,b-y)>.6);
        if(toward)bearing=Math.atan2(toward[0]-x,y-toward[1])*180/Math.PI;
      }else line.removeAttribute('d');
      arrow.setAttribute('transform',`rotate(${bearing}) scale(${font})`);
      // Prefer a short leader. Keep badge rectangles off pads and one another.
      let choice,cost=Infinity;
      for(const [dx,dy] of offsets){
        const a=x+font*dx,b=y+font*dy;
        let score=Math.hypot(dx,dy);
        if(Math.abs(dx-pins[i].dx)<.01&&Math.abs(dy-pins[i].dy)<.01)score-=.65;
        if(onPad&&Math.hypot(Math.max(0,Math.abs(dx)-2.1),Math.max(0,Math.abs(dy)-.85))*font<onPad[2])score+=25;
        const gutter=badges.size?font*3:-font;
        if(a<plan.min[0]-gutter||a>plan.max[0]+gutter||b<-plan.max[1]-.4*font||b>-plan.min[1]+.4*font)score+=60;
        for(const other of badges.values()){
          if(Math.abs(a-other.x)<3.85*font&&Math.abs(b-other.y)<1.8*font)score+=60;
        }
        if(b<-plan.max[1]+font||b>-plan.min[1]-font)score+=2;
        for(const [u,v,r] of pads)if(Math.hypot(Math.max(0,Math.abs(a-u)-2.3*font),Math.max(0,Math.abs(b-v)-font))<r)score+=10;
        for(const [u,v,U,V] of lanes){
          const ex=U-u,ey=V-v,t=Math.max(0,Math.min(1,((a-u)*ex+(b-v)*ey)/(ex*ex+ey*ey||1)));
          if(Math.abs(a-u-ex*t)<2.3*font&&Math.abs(b-v-ey*t)<1.2*font){score+=9;break;}
        }
        for(const [u,v] of placed)if(Math.abs(a-u)<4.35*font&&Math.abs(b-v)<1.9*font)score+=50;
        if(score<cost){cost=score;choice=[a,b];}
      }
      placed.push(choice);
      const dx=choice[0]-x,dy=choice[1]-y,cut=onPad?onPad[2]/Math.hypot(dx,dy):0;
      pins[i].dx=dx/font;pins[i].dy=dy/font;
      // Bend the leader around a neighbouring stand number if a direct
      // segment would obscure it. Keep the first visible point on the ring.
      const start=[dx*cut,dy*cut],end=[dx,dy];
      const crosses=([a,b],[u,v])=>pads.some(([px,py,r])=>{
        const ex=u-a,ey=v-b;
        const t=Math.min(1,Math.max(0,((px-x-a)*ex+(py-y-b)*ey)/(ex*ex+ey*ey||1)));
        return Math.hypot(px-x-a-t*ex,py-y-b-t*ey)<r*.82;
      });
      const bend=crosses(start,end)&&[[start[0],dy],[dx,start[1]]].find(p=>!crosses(start,p)&&!crosses(p,end));
      link.setAttribute('d',`M${start.join(' ')}${bend?' L'+bend.join(' '):''} L${dx} ${dy}`);
      badge.setAttribute('transform',`translate(${dx} ${dy}) scale(${font})`);
    }
  }
  place();
  const view=svg.ownerDocument?.defaultView;
  if(control?.locate&&view?.requestAnimationFrame){
    let last=0;
    const tick=now=>{
      if(!svg.isConnected)return;
      if(now-last>=65){last=now;place();}
      view.requestAnimationFrame(tick);
    };
    view.requestAnimationFrame(tick);
  }
}

export function uprightLayout(layout,resources) {
  const point=designAxes(layout);
  const corners=(layout.platform?.outline_m?.length?layout.platform.outline_m:
    layout.platform?.corners_m??[[-50,-40],[50,-40],[50,40],[-50,40]]).map(point);
  return {corners,resources:resources.map(r=>({...r,...(r.center_m?{center_m:point(r.center_m)}:{}),...(r.points_m?{points_m:r.points_m.map(point)}:{})})),
    min:[Math.min(...corners.map(p=>p[0])),Math.min(...corners.map(p=>p[1]))],max:[Math.max(...corners.map(p=>p[0])),Math.max(...corners.map(p=>p[1]))]};
}
// Charger labels live outside the deck, not on top of gates. The cabinet itself
// stays at its real position and a leader links it to its selectable badge.
export function chargerLabels(resources,min,max,font) {
  const labels=new Map(),mid=(min[0]+max[0])/2;
  for(const side of [-1,1]){
    const group=resources.filter(r=>r.kind==='charger'&&(r.center_m[0]<mid?-1:1)===side).sort((a,b)=>{
      const dy=b.center_m[1]-a.center_m[1];
      return Math.abs(dy)>1e-6?dy:a.id.localeCompare(b.id,undefined,{numeric:true});
    });
    const rows=[];for(const r of group){const y=Math.max(-r.center_m[1],rows.length?rows.at(-1).y+font*1.9:-max[1]);rows.push({r,y});}
    const shift=Math.max(0,(rows.at(-1)?.y??0)+font*.7+min[1]);
    for(const {r,y} of rows)labels.set(r.key,{x:(side<0?min[0]:max[0])+side*font*2.1,y:y-shift,width:font*3.1,height:font*1.35});
  }
  return labels;
}
// `states` is a resource key -> {state, occupants} map read from the day being
// flown. When it is given it is the answer; the example projection is only for
// when no day is loaded.
export function layoutView(document,record,resources,flights,closures,now,{demo=true,selected,onSelect=()=>{},states=null,
  movements=null,motion=null,carriers=null,control=null}={}) {
  const s=(tag,props,...children)=>buildSvg(document,tag,props,...children),l=record.layout??{};
  const plan=uprightLayout(l,resources),[x0,y0]=plan.min,[x1,y1]=plan.max;
  const width=Math.max(1,x1-x0),height=Math.max(1,y1-y0),font=Math.max(width/235,height/180)*10,margin=font*1.5;
  const badges=chargerLabels(plan.resources,plan.min,plan.max,font),rail=badges.size?font*3.9:0;
  const top=Math.min(-y1,...[...badges.values()].map(b=>b.y-b.height/2)),bottom=Math.max(-y0,...[...badges.values()].map(b=>b.y+b.height/2));
  const svg=s('svg',{class:'vp-layout',viewBox:`${x0-margin-rail} ${top-margin} ${width+2*(margin+rail)} ${bottom-top+2*margin}`,role:'group','aria-label':`${record.name} 자원 레이아웃`});
  svg.setAttribute('data-route-motion',motion===null?'auto':motion?'on':'off');
  const points=ps=>(ps??[]).map(([x,y])=>`${x},${-y}`).join(' ');
  const routes=groundRoutes(plan.resources,routeMovements(movements,flights,now,demo&&!states));
  const routeLayer=s('g',{class:'vp-route-layer','aria-hidden':'true'});
  for(const route of routes){
    const line=points(route.points),g=s('g',{class:'vp-route','data-direction':route.direction,'data-route-id':route.id,
      'data-from':route.from,'data-to':route.to,style:`--route-delay:${flowDelay(route.id,now)}ms;--route-period:${FLOW_PERIOD_MS}ms`},
      s('title',{text:`${route.aircraft_id??route.flight_id}, ${route.from} → ${route.to}, 저장 유도로 경로`}));
    for(const kind of ['glow','bed','flow'])g.append(s('polyline',{points:line,class:`vp-route-${kind}`,fill:'none','vector-effect':'non-scaling-stroke'}));
    // Fixed arrowheads keep direction readable with reduced motion enabled.
    for(let i=1;i<route.points.length;i++){
      const [ax,ay]=route.points[i-1],[bx,by]=route.points[i],length=Math.hypot(bx-ax,by-ay);
      if(length<font*2)continue;
      const x=(ax+bx)/2,y=-(ay+by)/2,angle=Math.atan2(ay-by,bx-ax)*180/Math.PI,size=font*.34;
      g.append(s('path',{class:'vp-route-arrow',d:`M${-size} ${-size} L0 0 L${-size} ${size}`,
        transform:`translate(${x} ${y}) rotate(${angle})`,'vector-effect':'non-scaling-stroke'}));
    }
    routeLayer.append(g);
  }
  svg.append(s('polygon',{points:points(plan.corners),class:'vp-deck'}),
    s('polygon',{points:points(plan.corners),class:'vp-deck-edge','aria-hidden':'true'}));
  const lanes=plan.resources.filter(r=>r.kind==='taxiway'&&r.points_m?.length);
  // Paint the network in one pass. Adjacent segments share their end caps,
  // so an intersection has the same density as a straight run.
  const network=lanes.map(r=>'M'+points(r.points_m)).join(' ');
  if(network)for(const layer of ['edge','pavement','axis'])svg.append(s('path',{
    d:network,class:'vp-lanes vp-lanes-'+layer,'vector-effect':'non-scaling-stroke','aria-hidden':'true'}));
  let routesAdded=false;
  for(const r of [...plan.resources.filter(x=>x.kind==='taxiway'),...plan.resources.filter(x=>x.kind!=='taxiway')]){
    if(r.kind!=='taxiway'&&!routesAdded){svg.append(routeLayer);routesAdded=true;}
    const state=states?.get(r.key)??resourceState(r,flights,closures,now,demo);
    const label=[`${RESOURCE_NAMES[r.kind]} ${r.id}`,STATUS[state.state],state.reason,state.activity].filter(Boolean).join(', ');
    const g=s('g',{class:'vp-resource','data-state':state.state,'data-selected':String(selected===r.key),role:'button',tabindex:'0','aria-label':label,'aria-pressed':String(selected===r.key),
      onclick:()=>onSelect(r.key),onkeydown:e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onSelect(r.key);}}},s('title',{text:label+(state.occupants.length?', '+state.occupants.join(', '):'')}));
    if(r.kind==='taxiway')g.append(s('polyline',{points:points(r.points_m),fill:'none',class:'vp-taxi',
      'vector-effect':'non-scaling-stroke'}),s('polyline',{points:points(r.points_m),fill:'none',class:'vp-taxi-hit',
      'vector-effect':'non-scaling-stroke'}));
    else {const [x,y]=r.center_m??[0,0],radius=r.radius_m??3;
      if(r.kind==='charger'){
        const b=badges.get(r.key),edge=b.x+(b.x<x0?b.width/2:-b.width/2);
        const elbow=edge+Math.sign(x-edge)*font*.7;
        g.append(s('path',{d:`M${x} ${-y} H${elbow+(x-elbow)*.18} L${elbow} ${b.y} H${edge}`,class:'vp-charger-leader'}),
          s('rect',{x:x-radius,y:-y-radius,width:2*radius,height:2*radius,rx:radius*.3}),
          s('rect',{x:b.x-b.width/2,y:b.y-b.height/2,width:b.width,height:b.height,rx:font*.3,class:'vp-charger-badge'}),
          s('text',{x:b.x,y:b.y,'text-anchor':'middle','dominant-baseline':'central','font-size':font*.9,text:r.id}));
      }else{
        g.setAttribute('data-kind',r.kind);
        g.append(s('circle',{cx:x,cy:-y,r:radius}));
        if(r.kind==='fato')g.append(s('circle',{class:'vp-fato-inner',cx:x,cy:-y,r:radius*.78}));
        const size=Math.min(font*.94,radius*(r.id.length>2 ? .8 : 1));
        g.append(s('text',{x,y:-y,'text-anchor':'middle','dominant-baseline':'central','font-size':size,text:r.id}));
      }
      if(state.state==='closed'||state.state==='conflict')g.append(s('path',{d:`M${x-radius*.6} ${-y+radius*.6} L${x+radius*.6} ${-y-radius*.6}`,class:'vp-closure-slash'}));
    }
    svg.append(g);
  }
  if(!routesAdded)svg.append(routeLayer);
  for(const route of routes){
    for(const id of [route.from,route.to]){
      const resource=plan.resources.find(r=>r.kind!=='taxiway'&&r.id===id);
      if(!resource?.center_m)continue;
      svg.append(s('circle',{class:'vp-route-terminal','data-direction':route.direction,
        cx:resource.center_m[0],cy:-resource.center_m[1],r:(resource.radius_m??3)+font*.32,
        fill:'none','vector-effect':'non-scaling-stroke','aria-hidden':'true'}));
    }
  }
  if(rail)svg.append(s('g',{class:'vp-compass','aria-hidden':'true',
      transform:`translate(${x0-rail*.6} ${top+font*1.5}) scale(${font})`},
    s('text',{x:0,y:-1.1,'text-anchor':'middle','font-size':.85,text:'N'}),
    s('circle',{r:.85}),
    s('path',{transform:`rotate(${-(l.frame?.heading_deg??0)})`,d:'M0 -.8 L.42 .52 L0 .25 L-.42 .52 Z'})));
  if(carriers?.length)drawCarriers(svg,s,l,plan,carriers,control,font,badges);
  svg.append(s('title',{text:'설계 축 정렬, 충전 라벨은 외곽 안내선 표시 (실제 시설 위치 변경 없음)'}));
  return svg;
}
export function weatherIcon(document,kind) {
  const s=(tag,props,...children)=>buildSvg(document,tag,props,...children),svg=s('svg',{viewBox:'0 0 64 64',class:'vp-weather-icon','aria-hidden':'true',focusable:'false'});
  if(kind==='sun'||kind==='partly'){
    svg.append(s('circle',{cx:kind==='partly'?23:32,cy:kind==='partly'?23:32,r:11,fill:'#f8d885'}));
    for(let i=0;i<8;i++){const a=i*Math.PI/4,c=kind==='partly'?23:32;svg.append(s('path',{d:`M${c+16*Math.cos(a)} ${c+16*Math.sin(a)} L${c+21*Math.cos(a)} ${c+21*Math.sin(a)}`,stroke:'#f8d885','stroke-width':3,'stroke-linecap':'round'}));}
  }
  if(kind==='broken')svg.append(s('circle',{cx:20,cy:20,r:11,fill:'#f8d885'}),s('path',{transform:'translate(20 1) scale(.68)',d:'M15 43 C3 43 5 27 17 28 C20 10 44 14 45 29 C60 26 63 44 49 44 Z',fill:'#93b4c6',stroke:'#e0edf3','stroke-width':1.5}));
  if(['cloud','partly','broken','rain','snow','fog','storm'].includes(kind))svg.append(s('path',{d:'M15 43 C3 43 5 27 17 28 C20 10 44 14 45 29 C60 26 63 44 49 44 Z',fill:'#bed4df',stroke:'#e0edf3','stroke-width':1.5}));
  if(kind==='rain')for(const x of [20,32,44])svg.append(s('path',{d:`M${x} 49 l-3 7`,stroke:'#83caec','stroke-width':3,'stroke-linecap':'round'}));
  if(kind==='snow')for(const x of [20,32,44])svg.append(s('text',{x,y:59,'text-anchor':'middle',fill:'#ccefff','font-size':15,text:'✳'}));
  if(kind==='storm')svg.append(s('path',{d:'M34 43 l-8 11 h7 l-4 9 13-14 h-8 l4-6',fill:'#f5d580'}));
  if(kind==='fog')svg.append(s('path',{d:'M12 50 H51 M17 56 H46',stroke:'#a9c4cf','stroke-width':3,'stroke-linecap':'round'}));
  if(kind==='unknown')svg.append(s('text',{x:32,y:40,'text-anchor':'middle',fill:'#b1c7d2','font-size':32,text:'—'}));
  return svg;
}
