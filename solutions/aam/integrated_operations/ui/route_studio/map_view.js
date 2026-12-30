// The route studio's map: a flat drawing in kilometres around one point, with
// city boundaries for bearings (no tiles, no globe). Tools:
//   select     click to select, drag a vertiport or waypoint to move it, drag
//              empty space to pan, wheel to zoom
//   vertiport  click to place one (its departure and arrival points come with it)
//   waypoint   click to place one
//   connect    click a vertiport or waypoint, then the next: the links between
//              them are made; empty space makes a waypoint on the way
// A selected vertiport shows a handle for the bearing of each of its departure and arrival points. The routes turn along the
// curves that are flown (visualization/web/route_curves.js).
import {addVertiport,addWaypoint,connect,moveItem,removeItem,turnFix,hitTest,findItem,findVertiport,positionOf,endpointPositions,shapesOf,
  boundsOf,destination,bearingDeg,distanceM} from './network_model.js';
const {linkPath}=await import(import.meta.url.startsWith('file:')
  ?'../../../../../visualization/web/route_curves.js':'/visualization/route_curves.js');

const NS='http://www.w3.org/2000/svg';
export const TOOLS=Object.freeze([
  {id:'select',label:'선택',key:'v',icon:'cursor'},
  {id:'vertiport',label:'버티포트',key:'p',icon:'vertiport'},
  {id:'waypoint',label:'경유점',key:'n',icon:'node'},
  {id:'connect',label:'항로',key:'t',icon:'route'},
]);
// The key of before, for hands that know it.
const OLD_KEYS={l:'connect'};
const HANDLE_M={exit:1600,entry:1000};   // beyond the point it turns

export class MapView{
  constructor({document=globalThis.document,host,history,proj,insets=null,onChange=()=>{},onSelect=()=>{},onTool=()=>{},onCursor=()=>{}}){
    Object.assign(this,{document,host,history,proj,onChange,onSelect,onTool,onCursor});
    // Asked at each fit: how much of the map the floating tools and panels cover now, in pixels from each edge.
    this.insetsOf=insets;
    this.tool='select';this.selected=null;this.from=null;this.gesture=null;this.cursor=null;this.readOnly=false;
    this.view={cx:0,cy:0,scale:14};this.overlay={checks:[],load:null,aircraft:[],ways:null};this.backdrop=[];
    // The fingers on the map (a phone's two-finger zoom), and how far up and in the scale bar keeps from the map's
    // bottom left corner (a phone's sheet, credit line and tool column there, set by the studio).
    this.touches=new Map();this.foot=0;this.footLeft=0;
    const svg=this.svg=document.createElementNS(NS,'svg');
    svg.setAttribute('class','rs-map');svg.setAttribute('tabindex','0');svg.setAttribute('role','application');
    svg.setAttribute('aria-label','항로망 지도');
    this.base=document.createElementNS(NS,'g');this.layer=document.createElementNS(NS,'g');
    this.fleet=document.createElementNS(NS,'g');this.fleet.setAttribute('class','rs-fleet');this.aircraftMarks=new Map();
    svg.append(this.base,this.layer,this.fleet);
    host.append(svg);
    this.down=e=>this.pointerDown(e);this.move=e=>this.pointerMove(e);this.up=e=>this.pointerUp(e);
    this.wheel=e=>this.onWheel(e);this.key=e=>this.onKey(e);this.leave=()=>{this.cursor=null;this.onCursor(null);};
    svg.addEventListener('pointerdown',this.down);svg.addEventListener('pointermove',this.move);
    svg.addEventListener('pointerup',this.up);svg.addEventListener('pointercancel',this.up);svg.addEventListener('pointerleave',this.leave);
    svg.addEventListener('wheel',this.wheel,{passive:false});svg.addEventListener('keydown',this.key);
    svg.addEventListener('contextmenu',e=>e.preventDefault());
  }
  get network(){return this.history.present;}
  size(){const r=this.svg.getBoundingClientRect?.();return {width:r?.width||900,height:r?.height||600,left:r?.left||0,top:r?.top||0};}
  // The network is fitted into what the floating parts leave in sight (never less than half the map across, nor a quarter
  // of it from top to foot: a phone held upright keeps its panels in one sheet along the bottom).
  fit(){
    const [x0,y0,x1,y1]=boundsOf(this.partOf?.()??this.network,this.proj),size=this.size(),inset={left:0,right:0,top:0,bottom:0,...this.insetsOf?.()};
    const span=(whole,a,b,most)=>{const k=a+b>whole*most?whole*most/(a+b):1;return [a*k,whole-(a+b)*k];};
    const [left,width]=span(size.width,inset.left,inset.right,.5),[top,height]=span(size.height,inset.top,inset.bottom,.75);
    const scale=Math.min(120,width/(x1-x0),height/(y1-y0));
    this.view={fitted:true,cx:(x0+x1)/2-(left+width/2-size.width/2)/scale,cy:(y0+y1)/2+(top+height/2-size.height/2)/scale,scale};
    this.render(true);
  }
  // Fitted again when what covers the map changes, unless the operator has moved the view since.
  refit(){if(this.view.fitted)this.fit();}
  world(event){
    const {width,height,left,top}=this.size(),{cx,cy,scale}=this.view;
    return [cx+(event.clientX-left-width/2)/scale,cy-(event.clientY-top-height/2)/scale];
  }
  point(event){const [x,y]=this.world(event);return this.proj.toPoint(x,y);}
  setTool(tool){if(this.readOnly&&tool!=='select')return;this.tool=tool;this.from=null;this.hover=null;this.svg.dataset.tool=tool;this.onTool(tool);this.render();}
  select(id){if(this.selected===id)return;this.selected=id;this.onSelect(id);this.render();}
  setOverlay(overlay){this.overlay={checks:[],load:null,aircraft:[],ways:null,...overlay};this.render();}
  setAircraft(aircraft){
    this.overlay.aircraft=aircraft;
    const active=new Set(),scale=9/this.view.scale;
    for(const craft of aircraft){
      active.add(craft.id);
      let mark=this.aircraftMarks.get(craft.id);
      if(!mark){
        mark=this.el('path',{class:'rs-aircraft',d:'M0 -1L.62 .8L0 .42L-.62 .8Z',role:'img'});
        mark.append(this.el('title',{}));this.fleet.append(mark);this.aircraftMarks.set(craft.id,mark);
      }
      const [x,y]=this.proj.toXY(craft);
      mark.setAttribute('transform',`translate(${x} ${-y}) rotate(${craft.heading??0}) scale(${scale})`);
      mark.setAttribute('data-state',craft.state);
      mark.setAttribute('data-layer',craft.altitude_layer==null?'':String(craft.altitude_layer));
      const phase={hold:'공중 대기',taxi_out:'출발 지상 이동',taxi_in:'도착 지상 이동',pad:'FATO 점유'}[craft.state];
      const details=[craft.id,craft.aircraft_id,craft.type_id,craft.altitude_layer==null?'':`${craft.altitude_layer+1}층`,
        Number.isFinite(craft.altitude_m)?`${Math.round(craft.altitude_m)} m ${(craft.altitude_reference??'').toUpperCase()}`:'',
        phase,Number.isFinite(craft.passengers)?`${craft.passengers}명`:'',craft.ground_location==='port'?'시설 중심 위치':''].filter(Boolean).join(', ');
      if(mark.firstElementChild.textContent!==details){mark.firstElementChild.textContent=details;mark.setAttribute('aria-label',details);}
    }
    for(const [id,mark] of this.aircraftMarks)if(!active.has(id)){mark.remove();this.aircraftMarks.delete(id);}
  }
  setReadOnly(value){this.readOnly=value;if(value)this.setTool('select');}
  // City outlines, as rings of [lon, lat]; drawn once per view change.
  setBackdrop(features){this.backdrop=features;this.render(true);}
  // What the hand draws stays under the hand: from the first mark on the view is no longer fitted by itself.
  commit(network){this.view.fitted=false;this.history.commit(network);this.onChange(network,true);this.render();}
  preview(network){this.history.preview(network);this.onChange(network,false);this.render();}

  handleAt(x,y){
    for(const {fix,at} of this.handles()){
      const [hx,hy]=this.proj.toXY(at);
      if(Math.hypot(x-hx,y-hy)<=Math.max(.35,9/this.view.scale))return fix.id;
    }
    return null;
  }
  // Where the selected vertiport's points can be taken hold of, to turn them.
  handles(){
    const vertiport=this.selected&&!this.readOnly&&findVertiport(this.network,this.selected);
    return vertiport?this.network.nodes.filter(node=>node.fix?.vertiport===vertiport.id).map(fix=>
      ({fix,vertiport,at:destination(vertiport,bearingDeg(vertiport,fix),distanceM(vertiport,fix)+HANDLE_M[fix.fix.role])})):[];
  }
  pointerDown(event){
    event.preventDefault?.();this.svg.focus?.({preventScroll:true});
    const [x,y]=this.world(event);this.svg.setPointerCapture?.(event.pointerId);
    // A second finger turns what the first began into a two-finger zoom; a third changes nothing.
    if(event.pointerType==='touch'){
      this.touches.set(event.pointerId,[event.clientX,event.clientY]);
      if(this.touches.size===2){this.startPinch();return;}
      if(this.touches.size>2)return;
    }
    const start={sx:event.clientX,sy:event.clientY,x,y,moved:false};
    if(event.button===1||event.button===2||(event.button===0&&event.altKey)){this.gesture={...start,type:'pan',view:{...this.view}};return;}
    if(this.tool==='select'){
      const handle=this.handleAt(x,y);
      if(handle){this.gesture={...start,type:'handle',handle,id:this.selected,before:this.network};return;}
      const hit=hitTest(this.network,this.proj,x,y,7/this.view.scale,this.overlay.ways);
      if(hit){
        this.select(hit.id);
        this.gesture=(hit.kind==='vertiport'||hit.kind==='node')&&!this.readOnly?{...start,type:'drag',id:hit.id,before:this.network}:{...start,type:'none'};
      }else this.gesture={...start,type:'pan',view:{...this.view},deselect:true};
      return;
    }
    this.gesture={...start,type:'place'};
  }
  // Two fingers zoom and move the map, whatever the tool (a phone has no wheel). What the first finger began goes back:
  // a drag returns to where it started, a press places nothing.
  startPinch(){
    const g=this.gesture;
    if(g&&(g.type==='drag'||g.type==='handle')&&g.moved)this.preview(g.before);
    const [a,b]=[...this.touches.values()];
    this.gesture={type:'pinch',sx:0,sy:0,moved:true,a,b,view:{...this.view}};
  }
  pinch(){
    const g=this.gesture,[a,b]=[...this.touches.values()];
    const apart=(p,q)=>Math.max(1,Math.hypot(p[0]-q[0],p[1]-q[1])),middle=(p,q)=>[(p[0]+q[0])/2,(p[1]+q[1])/2];
    const {width,height,left,top}=this.size(),from=middle(g.a,g.b),to=middle(a,b);
    const scale=Math.max(.05,Math.min(400,g.view.scale*apart(a,b)/apart(g.a,g.b)));
    // The place that was under the fingers' middle stays under it.
    const x=g.view.cx+(from[0]-left-width/2)/g.view.scale,y=g.view.cy-(from[1]-top-height/2)/g.view.scale;
    this.view={fitted:false,scale,cx:x-(to[0]-left-width/2)/scale,cy:y+(to[1]-top-height/2)/scale};this.render(true);
  }
  pointerMove(event){
    if(this.touches.has(event.pointerId)){
      this.touches.set(event.pointerId,[event.clientX,event.clientY]);
      if(this.gesture?.type==='pinch'){if(this.touches.size>1)this.pinch();return;}
    }
    const [x,y]=this.world(event);this.cursor=[x,y];this.onCursor(this.proj.toPoint(x,y));
    const g=this.gesture;
    if(!g){
      // The connect tool shows what a click would catch.
      if(this.tool==='connect'){const hit=hitTest(this.network,this.proj,x,y,7/this.view.scale,this.overlay.ways);
        const hover=hit?.kind==='vertiport'?hit.id:hit?.kind==='fix'?findItem(this.network,hit.id).item.fix.vertiport:null;
        if(hover!==this.hover||this.from){this.hover=hover;this.render();}}
      return;
    }
    if(Math.hypot(event.clientX-g.sx,event.clientY-g.sy)>3)g.moved=true;
    if(!g.moved)return;
    if(g.type==='pan'){
      this.view={...g.view,fitted:false,cx:g.view.cx-(event.clientX-g.sx)/this.view.scale,cy:g.view.cy+(event.clientY-g.sy)/this.view.scale};this.render(true);
    }else if(g.type==='drag')this.preview(moveItem(g.before,g.id,this.proj.toPoint(x,y)));
    else if(g.type==='handle'){
      const vertiport=findVertiport(g.before,g.id);
      let bearing=bearingDeg(vertiport,this.proj.toPoint(x,y));
      if(!event.shiftKey)bearing=Math.round(bearing/5)*5%360;
      this.preview(turnFix(g.before,g.handle,bearing));
    }
  }
  pointerUp(event){
    this.touches.delete(event.pointerId);
    // The fingers part: the zoom ends, and the one still down does nothing until it is lifted too.
    if(this.gesture?.type==='pinch'){this.gesture=this.touches.size?{type:'none',sx:event.clientX,sy:event.clientY,moved:true}:null;return;}
    const g=this.gesture;this.gesture=null;if(!g)return;
    if((g.type==='drag'||g.type==='handle')&&g.moved){const after=this.network;this.history.preview(g.before);this.commit(after);return;}
    if(g.type==='pan'){if(!g.moved&&g.deselect)this.select(null);return;}
    if(g.type!=='place'||g.moved||this.readOnly)return;
    const at=this.proj.toPoint(g.x,g.y);
    if(this.tool==='connect'){
      const hit=hitTest(this.network,this.proj,g.x,g.y,7/this.view.scale,this.overlay.ways);
      let network=this.network,target=null;
      if(hit?.kind==='vertiport'||hit?.kind==='node')target=hit.id;
      else if(hit?.kind==='fix')target=findItem(network,hit.id).item.fix.vertiport;
      else if(this.from){const made=addWaypoint(network,at);network=made.network;target=made.id;}   // a bend on the way
      if(!target)return;
      if(this.from&&this.from!==target)network=connect(network,this.from,target).network;
      // A route ends at a vertiport; from a waypoint it carries on.
      this.from=this.from&&findVertiport(network,target)?null:target;
      this.selected=target;this.onSelect(target);
      if(network!==this.network)this.commit(network);else this.render();
      return;
    }
    const made=this.tool==='vertiport'?addVertiport(this.network,at):addWaypoint(this.network,at);
    this.selected=made.id;this.onSelect(made.id);this.commit(made.network);
  }
  zoomBy(factor){this.view={...this.view,fitted:false,scale:Math.max(.05,Math.min(400,this.view.scale*factor))};this.render(true);}
  // `inset`, when given, is what the floating parts cover (a phone's sheet): the place stands in the middle of the rest.
  centreOn(id,inset=null){
    const at=positionOf(this.network,id)??findVertiport(this.network,id);if(!at)return;
    const [x,y]=this.proj.toXY(at),scale=Math.max(this.view.scale,18),c={left:0,right:0,top:0,bottom:0,...inset};
    this.view={fitted:false,cx:x-(c.left-c.right)/2/scale,cy:y+(c.top-c.bottom)/2/scale,scale};this.render(true);
  }
  onWheel(event){
    event.preventDefault();
    const [x,y]=this.world(event),scale=Math.max(.05,Math.min(400,this.view.scale*(event.deltaY<0?1.15:1/1.15))),k=this.view.scale/scale;
    this.view={scale,cx:x-(x-this.view.cx)*k,cy:y-(y-this.view.cy)*k};this.render(true);
  }
  onKey(event){
    const key=event.key,lower=key.length===1?key.toLowerCase():key,handled=()=>{event.preventDefault();event.stopPropagation();};
    if((event.ctrlKey||event.metaKey)&&lower==='z'){handled();this.onChange(event.shiftKey?this.history.redo():this.history.undo(),true);this.render();return;}
    if((event.ctrlKey||event.metaKey)&&lower==='y'){handled();this.onChange(this.history.redo(),true);this.render();return;}
    if(event.ctrlKey||event.metaKey||event.altKey)return;
    if(key==='Escape'){handled();if(this.from)this.from=null;else if(this.tool!=='select')this.setTool('select');else this.select(null);this.render();return;}
    const tool=TOOLS.find(item=>item.key===lower)?.id??OLD_KEYS[lower];
    if(tool){handled();this.setTool(tool);return;}
    if(lower==='0'||key==='Home'){handled();this.fit();return;}
    if(key==='+'||key==='='){handled();this.zoomBy(1.25);return;}
    if(key==='-'){handled();this.zoomBy(.8);return;}
    if((key==='Delete'||key==='Backspace')&&this.selected&&!this.readOnly){
      handled();const network=removeItem(this.network,this.selected);
      if(network!==this.network){this.selected=null;this.onSelect(null);this.commit(network);}
    }
  }

  el(tag,attrs={},text){
    const node=this.document.createElementNS(NS,tag);
    for(const [name,value] of Object.entries(attrs))if(value!==undefined&&value!==null)node.setAttribute(name,String(value));
    if(text!==undefined)node.textContent=text;
    return node;
  }
  renderBase(vx,vy,w,h){
    const el=(t,a,x)=>this.el(t,a,x),nodes=[],{scale}=this.view;
    const step=scale>=40?1:scale>=9?5:scale>=3?10:50;
    for(let x=Math.ceil(vx/step)*step;x<=vx+w;x+=step)nodes.push(el('line',{class:'rs-grid',x1:x,y1:vy,x2:x,y2:vy+h}));
    for(let y=Math.ceil(vy/step)*step;y<=vy+h;y+=step)nodes.push(el('line',{class:'rs-grid',x1:vx,y1:y,x2:vx+w,y2:y}));
    // Outlines: every ring that reaches into the view, thinned to what the zoom can show.
    const skip=Math.max(1,Math.round(.12/scale*60));
    for(const feature of this.backdrop){
      const [bx0,by0,bx1,by1]=feature.box;
      if(bx1<vx||bx0>vx+w||-by0<vy||-by1>vy+h)continue;
      let d='';
      for(const ring of feature.rings){
        for(let i=0;i<ring.length;i+=skip)d+=`${i?'L':'M'}${ring[i][0].toFixed(2)} ${(-ring[i][1]).toFixed(2)}`;
        d+='Z';
      }
      nodes.push(el('path',{class:'rs-land',d}));
      if(scale>=4)nodes.push(el('text',{class:'rs-place',x:(bx0+bx1)/2,y:-(by0+by1)/2,'font-size':13/scale},feature.name));
    }
    this.base.replaceChildren(...nodes);
  }
  render(base=false){
    const network=this.network,{width,height}=this.size(),{cx,cy,scale}=this.view,w=width/scale,h=height/scale,vx=cx-w/2,vy=-cy-h/2;
    this.svg.setAttribute('viewBox',`${vx} ${vy} ${w} ${h}`);
    if(base||!this.base.childNodes?.length)this.renderBase(vx,vy,w,h);
    const el=(t,a,x)=>this.el(t,a,x),px=n=>n/scale,xy=p=>{const [x,y]=this.proj.toXY(p);return [x,-y];};
    const flagged=new Set(this.overlay.checks.flatMap(item=>item.ids??[])),notes=new Map(),load=this.overlay.load,nodes=[];
    // What was found about a place stands in its tooltip, under its name.
    for(const {ids,message} of this.overlay.checks)if(ids?.length&&message&&!notes.has(ids[0]))notes.set(ids[0],message);
    const links=el('g',{class:'rs-links'}),positions=endpointPositions(network),shapes=shapesOf(network,this.proj,this.overlay.ways);
    for(const link of network.links){
      const shape=shapes.get(link.id),used=load?.get(link.id);if(!shape)continue;
      links.append(el('path',{class:`rs-link rs-link--${link.segment}`,d:linkPath(shape,([x,y])=>[x/1000,-y/1000],1/1000),'data-selected':this.selected===link.id||undefined,
        'data-load':used!==undefined?'on':undefined,style:used!==undefined?`--rs-load:${used.toFixed(3)}`:undefined}));
    }
    nodes.push(links);
    // Lengths on the cruise links once there is room to read them.
    if(scale>=9&&(network.links.length<100||scale>=35)){
      const lengths=el('g',{class:'rs-lengths'}),shown=[];
      for(const link of network.links){
        if(link.segment!=='F')continue;
        const a=positions.get(link.from),b=positions.get(link.to);if(!a||!b)continue;
        const [x1,y1]=xy(a),[x2,y2]=xy(b),km=Math.hypot(x2-x1,y2-y1),x=(x1+x2)/2,y=(y1+y2)/2-px(6);
        // Of the two directions of a route one length is enough where both would lie on each other.
        if(km*scale<70||shown.some(([sx,sy])=>Math.abs(x-sx)<px(50)&&Math.abs(y-sy)<px(13)))continue;
        shown.push([x,y]);lengths.append(el('text',{class:'rs-length',x,y,'font-size':px(11),'stroke-width':px(3)},`${km.toFixed(1)} km`));
      }
      nodes.push(lengths);
    }
    const marks=el('g',{class:'rs-marks'}),labels=[];
    // Place facility names first. At regional zoom, labels compete for actual screen space.
    const occupied=[],pointLabels=[];
    const placeLabel=(text,x,y,size,small=false,force=false)=>{
      const half=px((Array.from(text).reduce((length,ch)=>length+(ch.charCodeAt(0)>255?1:.61),0)*size+8)/2);
      const bounds={left:x-half,right:x+half,top:y-px(size+2),bottom:y+px(4)};
      if(bounds.right<vx||bounds.left>vx+w||bounds.bottom<vy||bounds.top>vy+h)return;
      if(!force&&occupied.some(b=>b.left<bounds.right&&b.right>bounds.left&&b.top<bounds.bottom&&b.bottom>bounds.top))return;
      occupied.push(bounds);
      labels.push(el('text',{class:small?'rs-label rs-label--small':'rs-label',x,y,'font-size':px(size),'stroke-width':px(3)},text));
    };
    for(const node of network.nodes){
      const [x,y]=xy(node),selected=this.selected===node.id||undefined;
      if(node.fix)marks.append(el('circle',{class:`rs-fix rs-fix--${node.fix.role}`,cx:x,cy:y,r:px(4),'data-selected':selected,'data-flagged':flagged.has(node.id)||undefined}));
      else{
        const detail=scale>=35||network.nodes.length<18;
        const point=el('circle',{class:'rs-waypoint',cx:x,cy:y,r:px(detail||selected?5:3),'data-selected':selected,'data-flagged':flagged.has(node.id)||undefined});
        point.append(el('title',{},notes.has(node.id)?`${node.name}\n${notes.get(node.id)}`:node.name));marks.append(point);
        if(selected)placeLabel(node.name,x,y-px(9),11,true,true);
        else if(scale>=9&&detail)pointLabels.push([node.name,x,y-px(9)]);
      }
    }
    const ports=this.selected?[...network.vertiports].sort((a,b)=>Number(b.id===this.selected)-Number(a.id===this.selected)):network.vertiports;
    for(const vertiport of ports){
      // Far out, the marks shrink and only the selected one is named, so a whole region stays readable.
      const [x,y]=xy(vertiport),s=px(scale>=4?11:7),selected=this.selected===vertiport.id;
      marks.append(el('rect',{class:'rs-vertiport',x:x-s,y:y-s,width:2*s,height:2*s,rx:px(4),'data-selected':selected||undefined,
        'data-flagged':flagged.has(vertiport.id)||undefined,'data-hover':this.hover===vertiport.id||undefined}));
      marks.append(el('path',{class:'rs-vertiport-h',d:`M${x-s*.36} ${y-s*.45}v${s*.9}M${x+s*.36} ${y-s*.45}v${s*.9}M${x-s*.36} ${y}h${s*.72}`}));
      if(scale>=4||selected)placeLabel(vertiport.name,x,y+s+px(14),13,false,selected);
      if(selected)for(const {fix,at} of this.handles()){
        const [hx,hy]=xy(at),name=fix.fix.role==='exit'?'departure':'approach';
        marks.append(el('line',{class:`rs-bearing rs-bearing--${name}`,x1:x,y1:y,x2:hx,y2:hy}),
          el('circle',{class:`rs-handle rs-handle--${name}`,cx:hx,cy:hy,r:px(6)}));
      }
    }
    for(const [title,x,y] of pointLabels)placeLabel(title,x,y,11,true);
    marks.append(...labels);nodes.push(marks);
    if(this.tool==='connect'&&this.from&&this.cursor){
      const a=positionOf(network,this.from)??findVertiport(network,this.from);
      if(a){const [x1,y1]=xy(a);nodes.push(el('line',{class:'rs-rubber',x1,y1,x2:this.cursor[0],y2:-this.cursor[1]}));}
    }
    this.setAircraft(this.overlay.aircraft);
    // A scale bar in the bottom left corner, never longer than its corner (120 px), and on a phone above its sheet or
    // credit line (this.foot) and beside its tool column (this.footLeft).
    const bar=[50,20,10,5,2,1,.5,.2,.1].find(km=>km*scale<=120)??.1,bars=el('g',{class:'rs-scale'});
    const foot=this.foot||0,inward=16+(this.footLeft||0);
    bars.append(el('line',{x1:vx+px(inward),y1:vy+h-px(16+foot),x2:vx+px(inward)+bar,y2:vy+h-px(16+foot)}),
      el('text',{x:vx+px(inward)+bar/2,y:vy+h-px(22+foot),'font-size':px(11)},`${bar} km`));
    nodes.push(bars);
    this.layer.replaceChildren(...nodes);
  }
  destroy(){
    const s=this.svg;s.removeEventListener('pointerdown',this.down);s.removeEventListener('pointermove',this.move);
    s.removeEventListener('pointerup',this.up);s.removeEventListener('pointercancel',this.up);s.removeEventListener('pointerleave',this.leave);
    s.removeEventListener('wheel',this.wheel);s.removeEventListener('keydown',this.key);s.remove();
  }
}

// GeoJSON city boundaries to what the map draws: rings in map kilometres with a box.
export function backdropFrom(geojson,proj){
  const out=[];
  for(const feature of geojson?.features??[]){
    const polygons=feature.geometry?.type==='MultiPolygon'?feature.geometry.coordinates:feature.geometry?.type==='Polygon'?[feature.geometry.coordinates]:[];
    const rings=polygons.map(polygon=>polygon[0].map(([longitude,latitude])=>proj.toXY({latitude,longitude})));
    if(!rings.length)continue;
    const xs=rings.flatMap(r=>r.map(p=>p[0])),ys=rings.flatMap(r=>r.map(p=>p[1]));
    const box=[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
    out.push({name:feature.properties?.name??'',rings,box});
  }
  return out;
}
