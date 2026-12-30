// The 2D drawing board. North is up, one unit is one metre. Tools:
//   select  click to select, drag to move, drag empty space to pan
//   fato / stand / node  click to place (stays armed, Esc returns to select)
//   link    click point after point to chain links; empty space makes a junction
// A selected FATO shows two handles: where arrivals come from and where
// departures go. Every finished gesture is one undo step.
import {addItem,addLink,moveItem,removeItem,updateItem,hitTest,snap,findItem,pointsOf,boundsOf,dimensionsFor,bearingPoint,linked,FATO_ROLES,
  alignSnap,duplicateItem,nearestGap} from './design_model.js';
import {APPROACH_D,HOLD_OFFSET_D,STATE_LABELS} from './playback.js';
import {aircraftVisualFor,aircraftScale} from './aircraft_visuals.js';
import {layoutOf} from './deck_scene3d.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';

const NS='http://www.w3.org/2000/svg';
let nextSlabPattern=0;
const pathOf=points=>points.map(([x,y],i)=>(i?'L':'M')+x+' '+(-y)).join(' ');
const linkKey=(a,b)=>a<b?`${a}\0${b}`:`${b}\0${a}`;
export const TOOLS=Object.freeze([
  {id:'select',label:'선택',key:'v',icon:'cursor'},
  {id:'fato',label:'FATO',key:'h',icon:'pad'},
  {id:'stand',label:'주기장',key:'p',icon:'stand'},
  {id:'link',label:'유도로',key:'t',icon:'taxiway'},
]);
// The keys of before, for hands that know them; N puts down a junction on its own (유도로 makes them on the way).
const OLD_KEYS={g:'stand',l:'link',n:'node'};
const HANDLE_REACH={approach:2.5,departure:3.3};   // in D

export class PlanView{
  constructor({document=globalThis.document,host,history,insets=null,onChange=()=>{},onSelect=()=>{},onTool=()=>{},onCursor=()=>{}}){
    Object.assign(this,{document,host,history,onChange,onSelect,onTool,onCursor});
    // Asked at each fit: how much of the board the floating parts cover now.
    this.insetsOf=insets;
    this.tool='select';this.selected=null;this.linkFrom=null;this.gesture=null;this.cursor=null;this.grid=1;this.guides=[];
    this.view={cx:0,cy:0,scale:6};this.minScale=.5;this.overlay={checks:[],usage:null,aircraft:[]};this.readOnly=false;
    // The fingers on the board (a phone's two-finger zoom), and how far up and in the scale bar keeps from the board's
    // bottom left corner (a phone's sheet, credit line and tool column there, set by the studio).
    this.touches=new Map();this.foot=0;this.footLeft=0;
    const svg=this.svg=document.createElementNS(NS,'svg');
    this.slabPattern='vs-concrete-'+(++nextSlabPattern);
    svg.setAttribute('class','vs-plan');svg.setAttribute('tabindex','0');svg.setAttribute('role','application');
    svg.setAttribute('aria-label','버티포트 배치 도면');
    host.append(svg);
    if(document.defaultView){
      Promise.all([import('/visualization/vertiport_paint.js'),import('/visualization/taxi_display.js')]).then(([{PAINT},{taxiDisplay}])=>{
        for(const name of ['deck','joint','edge','asphalt','centreline','stand','white','charger','chargerEdge','bolt'])
          svg.style.setProperty('--vs-paint-'+name,PAINT[name]);
        for(const [role,tint] of Object.entries(PAINT.fatoTint))svg.style.setProperty('--vs-tint-'+role,tint);
        this.taxiDisplay=taxiDisplay;this.surface=null;
        if(svg.isConnected)this.render();
      }).catch(()=>{}); // The local drawing can still paint straight centrelines.
    }
    this.down=event=>this.pointerDown(event);this.move=event=>this.pointerMove(event);this.up=event=>this.pointerUp(event);
    this.wheel=event=>this.onWheel(event);this.key=event=>this.onKey(event);this.leave=()=>{this.cursor=null;this.onCursor(null);};
    svg.addEventListener('pointerdown',this.down);svg.addEventListener('pointermove',this.move);
    svg.addEventListener('pointerup',this.up);svg.addEventListener('pointercancel',this.up);svg.addEventListener('pointerleave',this.leave);
    svg.addEventListener('wheel',this.wheel,{passive:false});svg.addEventListener('keydown',this.key);
    svg.addEventListener('contextmenu',event=>event.preventDefault());
  }
  get design(){return this.history.present;}
  get dims(){return dimensionsFor(this.design.vehicle_d_m);}
  size(){const r=this.svg.getBoundingClientRect?.();return {width:r?.width||800,height:r?.height||600,left:r?.left||0,top:r?.top||0};}
  // How much of the board the floating tools and panels cover, in pixels from each edge: the deck is fitted into
  // what is left in sight (DESIGN.md "바깥과 안"). Never more than two thirds of the board across, nor three quarters
  // of it from top to foot (a phone held upright keeps its panels in one sheet along the bottom).
  setInsets(insets){this.insets={left:0,right:0,top:0,bottom:0,...insets};}
  sight(){
    const size=this.size(),inset={left:0,right:0,top:0,bottom:0,...(this.insetsOf?.()??this.insets)};
    const span=(whole,a,b,most)=>{const k=a+b>whole*most?whole*most/(a+b):1;return [a*k,whole-(a+b)*k];};
    const [left,width]=span(size.width,inset.left,inset.right,2/3),[top,height]=span(size.height,inset.top,inset.bottom,.75);
    return {size,width,height,dx:left+width/2-size.width/2,dy:top+height/2-size.height/2};
  }
  // Fitted again when what covers the board changes, unless the operator has moved the view since.
  refit(){if(this.view.fitted)this.fit();}
  fit(){
    let [x0,y0,x1,y1]=boundsOf(this.design,this.dims);
    // What is drawn: the built vertiport (its deck edge, lounges and cabinets) may stand wider than the pads.
    const built=this.layout?.bounds_m;
    if(built){x0=Math.min(x0,built.min[0]);y0=Math.min(y0,built.min[1]);x1=Math.max(x1,built.max[0]);y1=Math.max(y1,built.max[1]);}
    const {width,height,dx,dy}=this.sight(),d=this.design.vehicle_d_m;
    if(this.overlay.replay){
      const include=([x,y])=>{
        x0=Math.min(x0,x-d*.6);x1=Math.max(x1,x+d*.6);y0=Math.min(y0,y-d*.6);y1=Math.max(y1,y+d*.6);
      };
      for(const fato of this.design.fatos){
        if(fato.role!=='takeoff'){
          const approach=bearingPoint(fato,fato.approach_deg,d*APPROACH_D);
          include(approach);
          include(bearingPoint({x:approach[0],y:approach[1]},fato.approach_deg+90,d*HOLD_OFFSET_D));
        }
        if(fato.role!=='landing')include(bearingPoint(fato,fato.departure_deg,d*APPROACH_D));
      }
    }
    const scale=this.overlay.replay?Math.min(Math.max(width*.5,width-72)/(x1-x0),Math.max(height*.5,height-42)/(y1-y0)):
      Math.min(width/(x1-x0+30),height/(y1-y0+30));
    this.minScale=this.overlay.replay?Math.min(.5,scale):.5;
    const fitted=Math.max(this.minScale,Math.min(40,scale));
    this.view={fitted:true,cx:(x0+x1)/2-dx/fitted,cy:(y0+y1)/2+dy/fitted,scale:fitted};
    this.render();
  }
  world(event){
    const {width,height,left,top}=this.size(),{cx,cy,scale}=this.view;
    return [cx+(event.clientX-left-width/2)/scale,cy-(event.clientY-top-height/2)/scale];
  }
  setTool(tool){
    if(this.readOnly&&tool!=='select')return;
    this.tool=tool;this.linkFrom=null;this.svg.dataset.tool=tool;this.onTool(tool);this.render();
  }
  select(id){if(this.selected===id)return;this.selected=id;this.onSelect(id);this.render();}
  setOverlay(overlay){this.overlay={checks:[],usage:null,aircraft:[],...overlay};this.render();}
  // The vertiport the map would draw for this design (the server's layout): the plan shows its deck, cabinets and
  // lounges where the 3D stands them. Null until it arrives, and the plan is drawn from the design alone.
  setLayout(layout){this.layout=layout??null;if(this.view.fitted)this.fit();else this.render();}
  setReadOnly(value){this.readOnly=value;if(value)this.setTool('select');}
  // What the hand draws stays under the hand: from the first mark on the view is no longer fitted by itself.
  commit(design){this.view.fitted=false;this.history.commit(design);this.onChange(design,true);this.render();}
  preview(design){this.history.preview(design);this.onChange(design,false);this.render();}

  handleAt(x,y){
    const found=this.selected&&findItem(this.design,this.selected);
    if(!found||found.kind!=='fato'||this.readOnly)return null;
    const d=this.design.vehicle_d_m,reach=Math.max(2.2,9/this.view.scale);
    for(const name of ['approach','departure']){
      if((name==='approach'&&found.item.role==='takeoff')||(name==='departure'&&found.item.role==='landing'))continue;
      const [hx,hy]=bearingPoint(found.item,found.item[`${name}_deg`],HANDLE_REACH[name]*d);
      if(Math.hypot(x-hx,y-hy)<=reach)return name;
    }
    return null;
  }
  pointerDown(event){
    // The drawing is redrawn while the press is handled, which would drop the
    // browser's own focus change on the floor: keep the keyboard here ourselves.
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
      if(handle){this.gesture={...start,type:'handle',handle,id:this.selected,before:this.design};return;}
      const hit=hitTest(this.design,x,y,{tolerance:6/this.view.scale});
      if(hit){
        this.select(hit.id);
        if(hit.kind!=='link'&&!this.readOnly){
          const item=findItem(this.design,hit.id).item;
          this.gesture={...start,type:'drag',id:hit.id,ox:item.x,oy:item.y,before:this.design};
        }else this.gesture={...start,type:'none'};
      }else this.gesture={...start,type:'pan',view:{...this.view},deselect:true};
      return;
    }
    this.gesture={...start,type:'place'};
  }
  // Two fingers zoom and move the drawing, whatever the tool (a phone has no wheel). What the first finger began goes
  // back: a drag returns to where it started, a press places nothing.
  startPinch(){
    const g=this.gesture;
    if(g&&(g.type==='drag'||g.type==='handle')&&g.moved)this.preview(g.before);
    const [a,b]=[...this.touches.values()];
    this.guides=[];this.gesture={type:'pinch',sx:0,sy:0,moved:true,a,b,view:{...this.view}};
  }
  pinch(){
    const g=this.gesture,[a,b]=[...this.touches.values()];
    const apart=(p,q)=>Math.max(1,Math.hypot(p[0]-q[0],p[1]-q[1])),middle=(p,q)=>[(p[0]+q[0])/2,(p[1]+q[1])/2];
    const {width,height,left,top}=this.size(),from=middle(g.a,g.b),to=middle(a,b);
    const scale=Math.max(this.minScale,Math.min(60,g.view.scale*apart(a,b)/apart(g.a,g.b)));
    // The point of the drawing that was under the fingers' middle stays under it.
    const x=g.view.cx+(from[0]-left-width/2)/g.view.scale,y=g.view.cy-(from[1]-top-height/2)/g.view.scale;
    this.view={fitted:false,scale,cx:x-(to[0]-left-width/2)/scale,cy:y+(to[1]-top-height/2)/scale};this.render();
  }
  pointerMove(event){
    if(this.touches.has(event.pointerId)){
      this.touches.set(event.pointerId,[event.clientX,event.clientY]);
      if(this.gesture?.type==='pinch'){if(this.touches.size>1)this.pinch();return;}
    }
    const [x,y]=this.world(event);this.cursor=[x,y];this.onCursor([x,y]);
    const g=this.gesture;
    if(!g){if(this.tool==='link'&&this.linkFrom)this.render();return;}
    if(Math.hypot(event.clientX-g.sx,event.clientY-g.sy)>3)g.moved=true;
    if(!g.moved)return;
    if(g.type==='pan'){
      this.view={...g.view,fitted:false,cx:g.view.cx-(event.clientX-g.sx)/this.view.scale,cy:g.view.cy+(event.clientY-g.sy)/this.view.scale};this.render();
    }else if(g.type==='drag'){
      const grid=event.shiftKey?0:this.grid;
      let nx=snap(g.ox+x-g.x,grid),ny=snap(g.oy+y-g.y,grid);this.guides=[];
      // Line up with the other pads and nodes unless Shift is held; the guide lines show what it caught.
      if(!event.shiftKey){const lined=alignSnap(g.before,g.id,nx,ny,Math.max(.6,7/this.view.scale));nx=lined.x;ny=lined.y;this.guides=lined.guides;}
      this.preview(moveItem(g.before,g.id,nx,ny));
    }else if(g.type==='handle'){
      const item=findItem(g.before,g.id).item;
      let bearing=(Math.atan2(x-item.x,y-item.y)*180/Math.PI+360)%360;
      if(!event.shiftKey)bearing=Math.round(bearing/5)*5%360;
      this.preview(updateItem(g.before,g.id,{[`${g.handle}_deg`]:bearing}));
    }
  }
  pointerUp(event){
    this.touches.delete(event.pointerId);
    // The fingers part: the zoom ends, and the one still down does nothing until it is lifted too.
    if(this.gesture?.type==='pinch'){this.gesture=this.touches.size?{type:'none',sx:event.clientX,sy:event.clientY,moved:true}:null;return;}
    const g=this.gesture;this.gesture=null;this.guides=[];if(!g)return;
    if((g.type==='drag'||g.type==='handle')&&g.moved){
      // The drag previewed over the present; record it as one step from where it began.
      const after=this.design;this.history.preview(g.before);this.commit(after);return;
    }
    if(g.type==='pan'){if(!g.moved&&g.deselect)this.select(null);return;}
    if(g.type!=='place'||g.moved||this.readOnly)return;
    const grid=event.shiftKey?0:this.grid,x=snap(g.x,grid),y=snap(g.y,grid);
    if(this.tool==='link'){
      const hit=hitTest(this.design,g.x,g.y,{tolerance:6/this.view.scale});
      let design=this.design,target=hit&&hit.kind!=='link'?hit.id:null;
      // A junction put down on empty ground is a point placed, and heard as one; joining two points already there is not.
      if(!target){const made=addItem(design,'node',x,y);design=made.design;target=made.id;soundCue('ui.place',{},this.document);}
      if(this.linkFrom&&this.linkFrom!==target&&!linked(design,this.linkFrom,target))design=addLink(design,this.linkFrom,target).design;
      this.linkFrom=target;this.selected=target;this.onSelect(target);
      if(design!==this.design)this.commit(design);else this.render();
      return;
    }
    // Put down, a pad or a point is heard (sound plan 10.9), and so is its copy and its removal below.
    // Dragging, snapping, turning a handle, nudging and undo are seen, and say nothing.
    const made=addItem(this.design,this.tool,x,y);
    this.selected=made.id;this.onSelect(made.id);this.commit(made.design);soundCue('ui.place',{},this.document);
  }
  zoomBy(factor){this.view={...this.view,fitted:false,scale:Math.max(this.minScale,Math.min(60,this.view.scale*factor))};this.render();}
  onWheel(event){
    event.preventDefault();
    const [x,y]=this.world(event),factor=event.deltaY<0?1.15:1/1.15,scale=Math.max(this.minScale,Math.min(60,this.view.scale*factor));
    const k=this.view.scale/scale;
    this.view={fitted:false,scale,cx:x-(x-this.view.cx)*k,cy:y-(y-this.view.cy)*k};this.render();
  }
  onKey(event){
    const key=event.key,lower=key.length===1?key.toLowerCase():key;
    const handled=()=>{event.preventDefault();event.stopPropagation();};
    if((event.ctrlKey||event.metaKey)&&lower==='z'){handled();this.onChange(event.shiftKey?this.history.redo():this.history.undo(),true);this.render();return;}
    if((event.ctrlKey||event.metaKey)&&lower==='y'){handled();this.onChange(this.history.redo(),true);this.render();return;}
    if((event.ctrlKey||event.metaKey)&&lower==='d'&&this.selected&&!this.readOnly){
      handled();const made=duplicateItem(this.design,this.selected);
      if(made.id){this.selected=made.id;this.onSelect(made.id);this.commit(made.design);soundCue('ui.place',{},this.document);}return;
    }
    if(event.ctrlKey||event.metaKey||event.altKey)return;
    if(key==='Escape'){handled();if(this.linkFrom)this.linkFrom=null;else if(this.tool!=='select')this.setTool('select');else this.select(null);this.render();return;}
    const tool=TOOLS.find(item=>item.key===lower)?.id??OLD_KEYS[lower];
    if(tool){handled();this.setTool(tool);return;}
    if(lower==='0'||key==='Home'){handled();this.fit();return;}
    if(key==='+'||key==='='){handled();this.zoomBy(1.25);return;}
    if(key==='-'){handled();this.zoomBy(.8);return;}
    if(this.readOnly||!this.selected)return;
    if(key==='Delete'||key==='Backspace'){handled();const design=removeItem(this.design,this.selected);if(design!==this.design)soundCue('ui.remove',{},this.document);this.selected=null;this.onSelect(null);this.commit(design);return;}
    const step=event.shiftKey?5:1,nudge={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,step],ArrowDown:[0,-step]}[key];
    const found=nudge&&findItem(this.design,this.selected);
    if(found&&found.kind!=='link'){handled();this.commit(moveItem(this.design,this.selected,found.item.x+nudge[0],found.item.y+nudge[1]));}
  }

  el(tag,attrs={},text){
    const node=this.document.createElementNS(NS,tag);
    for(const [name,value] of Object.entries(attrs))if(value!==undefined&&value!==null)node.setAttribute(name,String(value));
    if(text!==undefined)node.textContent=text;
    return node;
  }
  apronSurface(design,dims){
    if(this.surface?.design===design)return this.surface;
    const layout=layoutOf(design,dims),display=this.taxiDisplay?.(layout)??{lines:layout.edges,turns:[]};
    this.surface={design,edges:layout.edges,lines:new Map(display.lines.map(line=>[line.id,line])),turns:display.turns};
    return this.surface;
  }
  setPadAircraftLabels(aircraft){
    const covered=new Set();
    if(this.overlay.replay)for(const craft of aircraft){
      const ids=craft.facility?[craft.facility]:[craft.linkFrom,craft.linkTo];
      for(const id of ids){
        const pad=this.padMarkings.get(id);
        if(pad&&Math.hypot(craft.x-pad.x,craft.y-pad.y)<pad.r*.8)covered.add(pad.group);
      }
    }
    for(const group of this.coveredMarkings)if(!covered.has(group))group.removeAttribute('visibility');
    for(const group of covered)if(!this.coveredMarkings.has(group))group.setAttribute('visibility','hidden');
    this.coveredMarkings=covered;
  }
  concrete(x,y,width,height){
    const el=(tag,attrs)=>this.el(tag,attrs);
    const defs=el('defs'),tile={patternUnits:'userSpaceOnUse',x,y,width:15,height:15};
    const pattern=el('pattern',{id:this.slabPattern,...tile});
    const grain=el('filter',{id:this.slabPattern+'-grain',x:0,y:0,width:'100%',height:'100%','color-interpolation-filters':'sRGB'});
    grain.append(el('feTurbulence',{type:'fractalNoise',baseFrequency:2,numOctaves:2,stitchTiles:'stitch'}),
      el('feColorMatrix',{type:'saturate',values:0}));
    const aggregate=opacity=>el('rect',{width:15,height:15,opacity,filter:'url(#'+this.slabPattern+'-grain)'});
    pattern.append(el('rect',{class:'vs-concrete',width:15,height:15}),
      el('path',{class:'vs-concrete-tone',d:'M0 0h7.5v7.5H0z M7.5 7.5H15V15H7.5z'}),
      aggregate(.22),el('path',{class:'vs-concrete-joint',d:'M0 0H15 M0 7.5H15 M0 0V15 M7.5 0V15'}));
    for(const name of ['asphalt','stand-surface','tlof-surface']){
      const surface=el('pattern',{id:this.slabPattern+'-'+name,...tile});
      surface.append(el('rect',{class:'vs-'+name,width:15,height:15}),aggregate(.15));defs.append(surface);
    }
    const drain=el('pattern',{id:this.slabPattern+'-drain',patternUnits:'userSpaceOnUse',x,y,width:.36,height:5});
    drain.append(el('rect',{class:'vs-asphalt',width:.36,height:1.4}),
      el('path',{class:'vs-drain-slots',d:'M0 .25h.36 M0 .55h.36 M0 .85h.36 M0 1.15h.36'}));
    defs.append(grain,pattern,drain);
    const drainStrip=left=>el('rect',{x:left,y:y+3,width:.36,height:Math.max(0,height-6),fill:'url(#'+this.slabPattern+'-drain)'});
    return [defs,el('rect',{class:'vs-deck',x,y,width,height,fill:'url(#'+this.slabPattern+')'}),
      drainStrip(x+.52),drainStrip(x+width-.88),
      el('rect',{class:'vs-deck-rim',x:x+.2,y:y+.2,width:width-.4,height:height-.4})];
  }
  makeAircraft(id){
    const visual=aircraftVisualFor(id),scale=aircraftScale(visual,this.design.vehicle_d_m),frame=visual.frame;
    const group=this.el('g',{class:'vs-aircraft','data-id':id,'data-model':visual.id,role:'img'});
    const title=this.el('title'),picture=this.el('image',{href:visual.plan,
      x:frame.left*scale,y:frame.top*scale,width:frame.width*scale,height:frame.height*scale});
    const label=this.el('text',{class:'vs-aircraft-label','font-size':11/this.view.scale,
      y:this.design.vehicle_d_m*.54+10/this.view.scale,'aria-hidden':'true'});
    group.append(title,picture,label);this.fleet.append(group);
    return {group,picture,label,title,visual};
  }
  setAircraft(aircraft){
    this.overlay.aircraft=aircraft;
    if(!this.fleet)return;
    this.setPadAircraftLabels?.(aircraft);
    const active=new Set(),occupied=new Set(),labels=[],scale=this.view.scale;
    for(const craft of aircraft){
      active.add(craft.id);
      const line=craft.linkFrom&&craft.linkTo&&this.linkLines.get(linkKey(craft.linkFrom,craft.linkTo));
      if(line)occupied.add(line);
      let node=this.aircraftNodes.get(craft.id);
      if(!node){node=this.makeAircraft(craft.id);this.aircraftNodes.set(craft.id,node);}
      const {group,picture,label,title}=node;
      const phase=STATE_LABELS[craft.state]??craft.state;
      const description=`${craft.id} (${node.visual.name}), ${phase}`;
      if(node.state!==craft.state){
        node.state=craft.state;title.textContent=description;
        group.setAttribute('aria-label',description);group.setAttribute('data-state',craft.state);
      }
      group.setAttribute('transform',`translate(${craft.x} ${-craft.y})`);
      picture.setAttribute('transform',`rotate(${craft.heading??0})`);
      // Labels stay upright. Use the short identifier at overview scale and
      // suppress overlapping labels; the full phase remains in the tooltip.
      const caption=this.design.vehicle_d_m*scale>=65?description:String(craft.id);
      if(label.textContent!==caption)label.textContent=caption;
      const x=craft.x*scale,y=-craft.y*scale;
      const halfWidth=(caption.replace(/[^\x00-\x7f]/g,'WW').length*6+6)/2;
      const overlaps=labels.some(other=>Math.abs(x-other.x)<halfWidth+other.halfWidth&&Math.abs(y-other.y)<14);
      if(overlaps)label.setAttribute('display','none');
      else {label.removeAttribute('display');labels.push({x,y,halfWidth});}
    }
    for(const [id,node] of this.aircraftNodes){
      if(!active.has(id)){node.group.remove();this.aircraftNodes.delete(id);}
    }
    for(const line of this.occupiedLines)if(!occupied.has(line))line.removeAttribute('data-occupied');
    for(const line of occupied)if(!this.occupiedLines.has(line))line.setAttribute('data-occupied','true');
    this.occupiedLines=occupied;
  }
  render(){
    const svg=this.svg,design=this.design,dims=this.dims,{width,height}=this.size(),{cx,cy,scale}=this.view;
    const w=width/scale,h=height/scale,vx=cx-w/2,vy=-cy-h/2;
    svg.setAttribute('viewBox',`${vx} ${vy} ${w} ${h}`);
    const el=(tag,attrs,text)=>this.el(tag,attrs,text),px=n=>n/scale;
    const flagged=new Set(this.overlay.checks.flatMap(item=>item.ids??[])),usage=this.overlay.usage;
    const layers=[];
    // Grid: 10 m lines always, 1 m lines once they are far enough apart to read.
    const grid=el('g',{class:'vs-grid'});
    const lines=(step,cls)=>{
      for(let x=Math.ceil(vx/step)*step;x<=vx+w;x+=step)grid.append(el('line',{x1:x,y1:vy,x2:x,y2:vy+h,class:cls}));
      for(let y=Math.ceil(vy/step)*step;y<=vy+h;y+=step)grid.append(el('line',{x1:vx,y1:y,x2:vx+w,y2:y,class:cls}));
    };
    if(scale>=7)lines(1,'vs-grid-minor');
    lines(scale<1.6?50:10,'vs-grid-major');
    grid.append(el('line',{x1:vx,y1:0,x2:vx+w,y2:0,class:'vs-grid-axis'}),el('line',{x1:0,y1:vy,x2:0,y2:vy+h,class:'vs-grid-axis'}));
    layers.push(grid);
    let [x0,y0,x1,y1]=boundsOf(design,dims);
    const built=this.layout?.bounds_m;
    if(built){x0=Math.min(x0,built.min[0]);y0=Math.min(y0,built.min[1]);x1=Math.max(x1,built.max[0]);y1=Math.max(y1,built.max[1]);}
    if(design.fatos.length+design.stands.length+design.nodes.length)
      layers.push(...this.concrete(x0,-y1,x1-x0,y1-y0));
    // The boarding lounge (or, where a lounge has no room, the shelter) at each stand.
    const service=el('g',{class:'vs-service'});
    for(const point of this.layout?.boarding_points??[]){
      const lounge=point.lounge,shape=lounge?.corners_m?el('polygon',{class:'vs-lounge',points:lounge.corners_m.map(([x,y])=>`${x},${-y}`).join(' ')})
        :el('rect',{class:'vs-lounge vs-lounge--shelter',x:point.center_m[0]-point.size_m[0]/2,y:-point.center_m[1]-point.size_m[1]/2,
          width:point.size_m[0],height:point.size_m[1],rx:.2});
      shape.append(el('title',{},`${point.gate} ${lounge?'대합실':'승강 쉘터'}`));service.append(shape);
    }
    if(this.layout?.boarding_points?.length)layers.push(service);
    const cabinets=new Map((this.layout?.chargers??[]).map(item=>[item.gate,item.center_m]));
    const surface=this.apronSurface(design,dims),points=pointsOf(design);
    const linkUsage=el('g',{class:'vs-link-usage'}),pavement=el('g',{class:'vs-pavement'});
    const markings=el('g',{class:'vs-links'}),arrows=el('g',{class:'vs-directions'});
    this.linkLines=new Map();this.occupiedLines=new Set();
    const linkById=new Map(design.links.map(link=>[link.id,link]));
    for(const edge of surface.edges){
      const link=linkById.get(edge.id),a=points.get(link.from),b=points.get(link.to);
      const used=usage?.links?.get(link.id),d=pathOf(edge.points_m);
      if(used>0)linkUsage.append(el('path',{class:'vs-taxi-usage',d,'stroke-width':edge.width_m+2*Math.max(.28,px(1.25)),
        opacity:Math.min(1,used*2.5)}));
      pavement.append(el('path',{class:'vs-taxiway',d,stroke:'url(#'+this.slabPattern+'-asphalt)','stroke-width':edge.width_m,
        'data-selected':this.selected===link.id||undefined,'data-flagged':flagged.has(link.id)||undefined,
        'data-usage':used!==undefined?'on':undefined}));
      const centreline=el('path',{class:'vs-centreline',d:pathOf(surface.lines.get(edge.id).points_m),'data-direction':link.direction});
      markings.append(centreline);this.linkLines.set(linkKey(link.from,link.to),centreline);
      if(link.direction==='forward'){
        const mx=(a.x+b.x)/2,my=(a.y+b.y)/2,angle=Math.atan2(-(b.y-a.y),b.x-a.x)*180/Math.PI;
        arrows.append(el('path',{class:'vs-oneway',d:'M-1.1 -1.1 L.75 0 L-1.1 1.1',transform:`translate(${mx} ${-my}) rotate(${angle})`}));
      }
    }
    for(const turn of surface.turns)markings.append(el('path',{class:'vs-turn',d:pathOf(turn.points_m)}));
    // Lay the circular hardstands over the lane ends. Lead-ins and turns still
    // reach their registered centres, painted on top of both wearing surfaces.
    const hardstands=el('g',{class:'vs-hardstands'});
    for(const fato of design.fatos)hardstands.append(el('circle',{cx:fato.x,cy:-fato.y,r:dims.fato_radius_m,fill:'url(#'+this.slabPattern+')'}));
    for(const stand of design.stands)hardstands.append(el('circle',{cx:stand.x,cy:-stand.y,r:dims.gate_radius_m,fill:'url(#'+this.slabPattern+'-stand-surface)'}));
    layers.push(linkUsage,pavement,hardstands,markings,arrows);
    const pads=el('g',{class:'vs-pads'});
    this.padMarkings=new Map();this.coveredMarkings=new Set();
    const paintedId=(item,r,dy,fontSize,cls)=>{
      const group=el('g',{class:'vs-pad-markings','data-pad':item.id});
      group.append(el('text',{class:'vs-label '+cls,x:item.x,y:-item.y+1.1,dy:dy-1.1,'font-size':fontSize},item.id));
      this.padMarkings.set(item.id,{x:item.x,y:item.y,r,group});pads.append(group);
      return group;
    };
    const padState=(item,r,used)=>{
      const centre={cx:item.x,cy:-item.y};
      if(used>0){
        const fraction=Math.min(1,used);
        pads.append(el('circle',{class:'vs-usage-arc',...centre,r:r+.45,pathLength:1,'stroke-width':Math.max(.35,px(1.5)),
          'stroke-dasharray':fraction+' '+(1-fraction),transform:`rotate(-90 ${item.x} ${-item.y})`}));
      }
      if(flagged.has(item.id))pads.append(el('circle',{class:'vs-pad-flag',...centre,r:r+px(3)}));
      if(this.selected===item.id)pads.append(el('circle',{class:'vs-pad-selection',...centre,r:r+px(flagged.has(item.id)?6:3)}));
    };
    for(const fato of design.fatos){
      const state={'data-selected':this.selected===fato.id||undefined,'data-flagged':flagged.has(fato.id)||undefined};
      const centre={cx:fato.x,cy:-fato.y},r=dims.fato_radius_m,tlof=dims.tlof_radius_m;
      const role=FATO_ROLES[fato.role];
      pads.append(el('circle',{class:'vs-safety',...centre,r:r+dims.safety_margin_m}));
      const used=usage?.fatos?.get(fato.id);
      const fatoRing=el('circle',{class:'vs-fato',...centre,r,'data-role':fato.role,...state,'data-usage':used!==undefined?'on':undefined});
      fatoRing.append(el('title',{},fato.id+' '+role));
      pads.append(fatoRing,el('circle',{class:'vs-tlof',...centre,r:tlof,fill:'url(#'+this.slabPattern+'-tlof-surface)'}));padState(fato,r,used);
      // A pad's name is painted to its size, but never drawn under 11 px however far the drawing is zoomed out.
      const labels=paintedId(fato,r,tlof*.64,Math.max(px(11),Math.min(tlof*.52,Math.max(1.4,px(11)))),'vs-fato-id');
      labels.append(el('text',{class:'vs-fato-letter',x:fato.x,y:-fato.y-tlof*.08,'font-size':tlof*.95},'F'));
      if(r*scale>=35)labels.append(el('text',{class:'vs-sublabel',x:fato.x,y:-fato.y+tlof+(r-tlof)*.45,
        'font-size':Math.min((r-tlof)*.68,Math.max(r*.15,px(11)))},role));
      const d=design.vehicle_d_m,edge=dims.fato_radius_m+dims.safety_margin_m;
      const arrow=(name,cls)=>{
        const tip=bearingPoint(fato,fato[`${name}_deg`],HANDLE_REACH[name]*d),base=bearingPoint(fato,fato[`${name}_deg`],edge);
        const [from,to]=name==='approach'?[tip,base]:[base,tip],angle=Math.atan2(-(to[1]-from[1]),to[0]-from[0])*180/Math.PI;
        pads.append(el('line',{class:`vs-flight ${cls}`,x1:from[0],y1:-from[1],x2:to[0],y2:-to[1]}));
        pads.append(el('path',{class:`vs-flight-head ${cls}`,d:'M-2.6 -1.6 L0 0 L-2.6 1.6 Z',transform:`translate(${to[0]} ${-to[1]}) rotate(${angle})`}));
        if(this.selected===fato.id&&!this.readOnly)pads.append(el('circle',{class:`vs-handle ${cls}`,cx:tip[0],cy:-tip[1],r:px(6)}));
      };
      if(fato.role!=='takeoff')arrow('approach','vs-approach');
      if(fato.role!=='landing')arrow('departure','vs-departure');
    }
    for(const stand of design.stands){
      const used=usage?.stands?.get(stand.id),r=dims.gate_radius_m,centre={cx:stand.x,cy:-stand.y};
      const ring=el('circle',{class:'vs-stand',...centre,r,'data-selected':this.selected===stand.id||undefined,
        'data-flagged':flagged.has(stand.id)||undefined,'data-usage':used!==undefined?'on':undefined});
      ring.append(el('title',{},stand.id+' 주기장'));
      pads.append(ring,el('circle',{class:'vs-stand-centre',...centre,r:.3}));padState(stand,r,used);
      if(stand.charger){
        const at=cabinets.get(stand.id)??[stand.x+r*.86,stand.y-r*.86];
        const charger=el('g',{class:'vs-charger',transform:`translate(${at[0]} ${-at[1]})`});
        charger.append(el('title',{},stand.id+' 충전기'),el('rect',{x:-.85,y:-.65,width:1.7,height:1.3,rx:.12}),
          el('path',{d:'M.1 -.48 L-.37 .1 H-.04 L-.1 .48 L.37 -.1 H.04 Z'}));pads.append(charger);
      }
      paintedId(stand,r,-r*.45,Math.max(px(11),Math.min(r*.7,Math.max(r*.32,px(11)))),'vs-stand-id');
    }
    for(const node of design.nodes)if(!this.readOnly||this.selected===node.id)
      pads.append(el('circle',{class:'vs-node',cx:node.x,cy:-node.y,r:px(3.5),'data-selected':this.selected===node.id||undefined}));
    layers.push(pads);
    // The selected pad's clearance to its nearest neighbour (drawn over the lengths below).
    const gap=this.selected&&!this.readOnly?nearestGap(design,this.selected,dims):null;
    const gapAt=gap?[(gap.from[0]+gap.to[0])/2,-(gap.from[1]+gap.to[1])/2-px(6)]:null;
    // Lengths on the taxi links once there is room to read them; a length that would sit under the clearance gives way.
    if(!this.readOnly&&scale>=5){
      const lengths=el('g',{class:'vs-lengths'});
      const clearance=point=>point.kind==='fato'?dims.fato_radius_m+dims.safety_margin_m:point.kind==='stand'?dims.gate_radius_m:0;
      for(const link of design.links){
        const a=points.get(link.from),b=points.get(link.to);if(!a||!b)continue;
        const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy),start=clearance(a),end=clearance(b);
        if((length-start-end)*scale<30)continue;
        const t=(start+(length-start-end)/2)/length,x=a.x+t*dx,y=-(a.y+t*dy)-px(5);
        if(gapAt&&Math.abs(x-gapAt[0])<px(44)&&Math.abs(y-gapAt[1])<px(14))continue;
        lengths.append(el('text',{class:'vs-length',x,y,'font-size':px(11)},`${length.toFixed(length<10?1:0)} m`));
      }
      layers.push(lengths);
    }
    if(gap){
      layers.push(el('line',{class:'vs-dim','data-tight':gap.gap_m<dims.safety_margin_m||undefined,x1:gap.from[0],y1:-gap.from[1],x2:gap.to[0],y2:-gap.to[1]}),
        el('text',{class:'vs-dim-label','data-tight':gap.gap_m<dims.safety_margin_m||undefined,x:gapAt[0],y:gapAt[1],
          'font-size':px(11)},`${gap.gap_m.toFixed(1)} m`));
    }
    for(const guide of this.guides){
      const reach=dims.fato_radius_m*2;
      layers.push(guide.axis==='x'?el('line',{class:'vs-guide',x1:guide.value,x2:guide.value,y1:-(guide.from-reach),y2:-(guide.to+reach)}):
        el('line',{class:'vs-guide',y1:-guide.value,y2:-guide.value,x1:guide.from-reach,x2:guide.to+reach}));
    }
    if(this.tool==='link'&&this.linkFrom&&this.cursor){
      const a=points.get(this.linkFrom);
      if(a)layers.push(el('line',{class:'vs-rubber',x1:a.x,y1:-a.y,x2:this.cursor[0],y2:-this.cursor[1]}));
    }
    this.fleet=el('g',{class:'vs-fleet'});this.aircraftNodes=new Map();
    this.setAircraft(this.overlay.aircraft);layers.push(this.fleet);
    // A scale bar in the bottom left corner, drawn in screen space, never longer than its corner (120 px), and on a
    // phone above its sheet or credit line (this.foot) and beside its tool column (this.footLeft).
    const bar=[100,50,20,10,5,2,1].find(metres=>metres*scale<=120)??1,foot=this.foot||0,inward=16+(this.footLeft||0);
    const scaleBar=el('g',{class:'vs-scale'});
    scaleBar.append(el('line',{x1:vx+px(inward),y1:vy+h-px(16+foot),x2:vx+px(inward)+bar,y2:vy+h-px(16+foot)}),
      el('text',{x:vx+px(inward)+bar/2,y:vy+h-px(22+foot),'font-size':px(11)},`${bar} m`));
    layers.push(scaleBar);
    svg.replaceChildren(...layers);
    svg.style?.setProperty?.('--vs-px',String(1/scale));
  }
  destroy(){
    const s=this.svg;s.removeEventListener('pointerdown',this.down);s.removeEventListener('pointermove',this.move);
    s.removeEventListener('pointerup',this.up);s.removeEventListener('pointercancel',this.up);s.removeEventListener('pointerleave',this.leave);
    s.removeEventListener('wheel',this.wheel);s.removeEventListener('keydown',this.key);s.remove();
  }
}
