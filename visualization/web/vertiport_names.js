// The names of the vertiports on the map: one slim dark plate each, with the number of aircraft that are there now behind
// the name, where the traffic is known.
//
// A plate stands under the light of its vertiport (vertiport_lights.js), or beside it where there is no room, and none lies
// over another, over a light or over a beam. While the map moves every plate keeps the side it is on: one that comes to lie
// over a more important one steps back, and waits. Only once the map rests are the sides chosen anew, and one that changes
// its side goes out there and comes in here. Nothing is measured on the page: the places come from the camera of the
// picture being drawn.
//
// A plate is two pictures, the plate with its name and the number that lies on it: there are as many plates as vertiports, and
// they share a couple of dozen numbers between them. Near a vertiport its name stands over the building and is the layer's own
// (vertiport_layer.js).
import {unveiled} from './overview_share.js';
import {cameraGroundHeight,reachAlpha,reachFor} from './overlay_reach.js';
import {beamMetres,presenceMap,RING_PIXELS} from './vertiport_lights.js';

export const NAME_HEIGHT=20;
const PAD=8,GAP=5,RADIUS=6,FAR_METRES=260000;
// How long a plate takes to come or go, how long the map has to rest before sides are chosen, and how often one that waits
// looks for room while the map moves.
export const NAME_FADE_MS=180,REST_MS=240,WAIT_MS=700,COVER_MS=600;
// The side a plate would like best comes first.
export const SIDES=Object.freeze(['below','right','left','lowerRight','lowerLeft','upperRight','upperLeft']);
const STYLES=Object.freeze({
  rest:{ground:'rgba(7,21,32,.86)',edge:'rgba(150,226,244,.26)',line:1,name:'#eaf6fb',number:'#63d8f5'},
  hover:{ground:'rgba(9,30,45,.92)',edge:'rgba(196,242,252,.72)',line:1,name:'#ffffff',number:'#7fe3fa'},
  selected:{ground:'rgba(9,34,50,.94)',edge:'#6fdcf5',line:1.5,name:'#ffffff',number:'#7fe3fa'},
  scope:{ground:'rgba(8,32,30,.92)',edge:'#8af2b8',line:1.5,name:'#c9f9dd',number:'#8af2b8'},
  from:{ground:'rgba(7,32,32,.92)',edge:'#87f3d3',line:1.5,name:'#c6fbea',number:'#87f3d3'},
  to:{ground:'rgba(38,27,9,.92)',edge:'#ffcf85',line:1.5,name:'#ffe7c2',number:'#ffcf85'},
});
const WEIGHT=Object.freeze({rest:0,hover:400,scope:300,from:500,to:500,selected:600}),CHOSEN=300;
const FONT='"Pretendard Variable",Pretendard,"Segoe UI","Malgun Gothic",sans-serif';

const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
const smooth=(low,high,value)=>{const t=clamp((value-low)/(high-low),0,1);return t*t*(3-2*t);};
const roughWidth=(text,size)=>[...text].reduce((sum,letter)=>sum+(letter.charCodeAt(0)>0x2e7f?size:size*.6),0);

// Where a plate of this size lies for a side, from the foot of its vertiport (CSS px, x to the right, y down). `ring` is
// how far the ring reaches across, `flat` how far it reaches up and down as it lies there.
export function besideRing(side,width,height,ring,flat){
  switch(side){
    case 'right':return {x:ring+6,y:-height/2};
    case 'left':return {x:-ring-6-width,y:-height/2};
    case 'lowerRight':return {x:ring*.4+4,y:flat*.6+3};
    case 'lowerLeft':return {x:-ring*.4-4-width,y:flat*.6+3};
    case 'upperRight':return {x:ring*.4+5,y:-flat*.6-3-height};
    case 'upperLeft':return {x:-ring*.4-5-width,y:-flat*.6-3-height};
    default:return {x:-width/2,y:flat+5};
  }
}
// What lies outside a picture of this size: a plate cut in two by its edge names nothing.
const FAR_OUT=1e5;
export const beyondTheEdge=(width,height)=>[{x:-FAR_OUT,y:-FAR_OUT,width:FAR_OUT+2,height:2*FAR_OUT},{x:width-2,y:-FAR_OUT,width:FAR_OUT,height:2*FAR_OUT},
  {x:-FAR_OUT,y:-FAR_OUT,width:2*FAR_OUT,height:FAR_OUT+2},{x:-FAR_OUT,y:height-2,width:2*FAR_OUT,height:FAR_OUT}];
const meets=(a,b,room=0)=>a.x-room<b.x+b.width&&b.x<a.x+a.width+room&&a.y-room<b.y+b.height&&b.y<a.y+a.height+room;

// Which plates are shown and on which side. `ports` come with their place on the screen (`at`), the size of their plate,
// `ring`, `flat`, the length of their beam on the screen (`beam`), a weight, and what they are now: `on` and `side`.
// `rest`: the map stands still, so sides may be chosen; otherwise a shown plate only ever steps back, and one that waits
// comes back when `look` says so and there is plenty of room. Answers a Map from port to its side, or null for none.
// `taken`: what else lies on the picture, where no plate goes.
export function arrangeNames(ports,{rest=true,look=rest,taken=[]}={}){
  const order=[...ports].sort((a,b)=>(b.weight+(b.on?3:0))-(a.weight+(a.on?3:0))||(a.id<b.id?-1:1));
  const plates=[],lights=[];
  for(const port of order){
    const {at,ring,flat,beam}=port;
    lights.push({port,x:at.x-ring*.8,y:at.y-flat*.8,width:ring*1.6,height:flat*1.6});
    if(beam>4)lights.push({port,x:at.x-3,y:at.y-beam*.82,width:6,height:beam*.82});
  }
  const chosen=new Map();
  const at=(port,side)=>{const place=besideRing(side,port.width,port.height,port.ring,port.flat);
    return {x:port.at.x+place.x,y:port.at.y+place.y,width:port.width,height:port.height};};
  const free=(port,box,room,all)=>!plates.some(plate=>meets(box,plate,room))&&
    (!all||(all==='plates'||!lights.some(light=>light.port!==port&&meets(box,light,0)))&&!taken.some(other=>meets(box,other,2)));
  for(const port of order){
    let side=null;
    if(port.on&&port.side){
      // One that is shown keeps its side for as long as it can: it may come a little closer than a new one.
      const box=at(port,port.side);
      if(free(port,box,rest?1:-2,rest))side=port.side;
    }
    if(!side&&(rest||look&&!port.on)){
      const room=rest?3:8;
      side=(rest||!port.side?SIDES:[port.side]).find(name=>free(port,at(port,name),room,true))??null;
      // One that was chosen is always named: where every side is taken by the lights of others it lies over them.
      if(!side&&rest&&port.weight>=CHOSEN)side=SIDES.find(name=>free(port,at(port,name),room,'plates'))??null;
    }
    chosen.set(port,side);
    if(side)plates.push(at(port,side));
  }
  return chosen;
}

class PortName{
  constructor(id){
    Object.assign(this,{id,position:null,text:'',note:'',role:'rest',faint:1,shown:true,here:null,ring:RING_PIXELS.rest,
      // What is drawn: its side, whether it is meant to be there, and how much of it is.
      side:null,next:null,on:false,alpha:0,parts:[null,null],keys:[null,null],width:0,height:NAME_HEIGHT,numberAt:0,
      at:{x:0,y:0},flat:0,beam:0,reach:0,seen:false,hidden:false,weight:0,offset:null,tone:-1});
  }
}

export class VertiportNames{
  static fits(C,scene,document=globalThis.document){
    return Boolean(scene?.primitives?.add&&scene.canvas&&C.BillboardCollection&&C.SceneTransforms?.worldToWindowCoordinates&&
      C.Cartesian2&&typeof document?.createElement==='function'&&scene.context?.webgl2);
  }
  // `near()`: how close (m) the layer's own name over the building takes over. `changed` hears that plates have moved, so
  // whatever else is written on the map can keep clear of them.
  constructor(C,scene,{document=globalThis.document,near=()=>8000,changed=()=>{}}={}){
    Object.assign(this,{C,scene,document,near,changed});
    // The windows and tools over the map, as rectangles (CSS px): asked for while the map rests, once in a while.
    this.taken=()=>[];this.covers=[];this.askedAt=-Infinity;
    this.ports=new Map();this.visible=true;this.closed=false;this.scale=1;
    this.presence=new Map();this.known=false;
    this.images=new Map();this.widths=new Map();this.measurer=null;this.generation=0;
    this.stamp=[];this.movedAt=0;this.lookedAt=0;this.rested=false;this.drawnAt=0;this.dirty=true;this.sight=0;
    this.scratch=new C.Cartesian2();this.top=new C.Cartesian3();this.carto=new C.Cartographic();
    // See-through throughout: one draw, and nothing of it hides what is drawn after it.
    this.billboards=new C.BillboardCollection({scene,blendOption:C.BlendOption?.TRANSLUCENT});
    this.last=[];
    this.motion=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')??null;
    this.primitive=scene.primitives.add({update:frame=>this.update(frame),isDestroyed:()=>this.closed,destroy:()=>this.release()});
    document.fonts?.ready?.then?.(()=>{if(!this.closed)this.restyle();}).catch?.(()=>{});
  }
  get still(){return Boolean(this.motion?.matches||this.document?.documentElement?.classList?.contains?.('reduce-motion'));}
  has(id){return this.ports.has(id);}
  set(id,position,text){
    let port=this.ports.get(id);
    if(!port)this.ports.set(id,port=new PortName(id));
    port.position=position;port.here=this.numberAt(id);
    for(const part of port.parts)if(part)part.position=position;
    if(text!==undefined)port.text=String(text??'');
    this.paint(port);
    return port;
  }
  remove(id){
    const port=this.ports.get(id);
    if(!port)return;
    for(const part of port.parts)if(part)this.billboards.remove(part);
    this.ports.delete(id);this.dirty=true;
  }
  mark(id,{role='rest',faint=1,shown=true,text}={}){
    const port=this.ports.get(id);
    if(!port)return;
    if(port.shown!==shown||port.role!==role)this.dirty=true;
    Object.assign(port,{role,faint,shown,ring:RING_PIXELS[role==='rest'?'rest':role==='hover'?'hover':'selected']});
    if(text!==undefined)port.text=String(text??'');
    this.paint(port);
  }
  // The words alone, and what stands behind them where the map writes how many are there: how far it is, in a flight room.
  say(id,text,note=''){
    const port=this.ports.get(id);
    if(!port||port.text===text&&port.note===note)return;
    port.text=text;port.note=note;this.paint(port);
  }
  reveal(id,shown){
    const port=this.ports.get(id);
    if(port&&port.shown!==shown){port.shown=shown;this.dirty=true;}
  }
  setScale(scale){
    if(!(scale>0)||scale===this.scale)return;
    this.scale=scale;this.restyle();
  }
  setPresence(presence){
    this.presence=presenceMap(presence);this.known=this.presence.size>0;
    for(const port of this.ports.values()){
      const here=this.numberAt(port.id);
      if(here!==port.here){port.here=here;this.paint(port);}
    }
  }
  numberAt(id){const here=this.presence.get(id)?.here;return this.known&&here>0?here:null;}
  restyle(){this.widths.clear();this.generation++;for(const port of this.ports.values()){port.keys=[null,null];this.paint(port);}}

  // ---- the pictures ---------------------------------------------------------
  context(){
    if(this.measurer===null){try{this.measurer=this.document.createElement('canvas').getContext('2d')??false;}catch{this.measurer=false;}}
    return this.measurer||null;
  }
  font(size=12){
    const root=this.document.documentElement,view=this.document.defaultView??globalThis;
    this.family??=(root&&view.getComputedStyle?view.getComputedStyle(root).getPropertyValue('--adt-font')?.trim():'')||FONT;
    return `600 ${size}px ${this.family}`;
  }
  textWidth(text){
    let width=this.widths.get(text);
    if(width===undefined){
      const context=this.context();
      if(context){context.font=this.font();width=context.measureText(text).width;}else width=roughWidth(text,12);
      this.widths.set(text,width=Math.ceil(width));
    }
    return width;
  }
  paint(port){
    const name=port.text,number=port.note||(port.here===null?'':String(port.here)),style=STYLES[port.role]?port.role:'rest';
    const wanted=[name?this.plate(name,number.replace(/\d/g,'0'),style):null,name&&number?this.number(number,style):null];
    port.late=wanted.map(entry=>!entry||this.loaded(entry,port.position)).includes(false);
    if(port.late){this.scene?.requestRender?.();return;}
    const width=wanted[0]?.width??0;
    if(width!==port.width)this.dirty=true;
    port.width=width;port.numberAt=(PAD+this.textWidth(name)+GAP)*this.scale;port.height=NAME_HEIGHT*this.scale;
    wanted.forEach((entry,index)=>{
      let part=port.parts[index];
      if(!entry){if(part){this.billboards.remove(part);port.parts[index]=null;port.keys[index]=null;}return;}
      if(!part){
        const {C}=this;
        part=port.parts[index]=this.billboards.add({id:`vertiport:${port.id}:light-name`,position:port.position,show:false,
          horizontalOrigin:C.HorizontalOrigin.LEFT,verticalOrigin:C.VerticalOrigin.TOP,disableDepthTestDistance:Number.POSITIVE_INFINITY});
        port.offset=null;port.tone=-1;
      }
      if(port.keys[index]===entry.id)return;
      port.keys[index]=entry.id;
      if(part.setImage)part.setImage(entry.id,entry.canvas);else part.image=entry.canvas;
      part.width=entry.width;part.height=entry.height;port.offset=null;
    });
  }
  // Whether the engine has a picture. It takes a picture or two to load one, and a plate given it at once would show the
  // whole atlas until then: a billboard nobody sees loads it, and the plate keeps what it has.
  loaded(entry,position){
    if(entry.ready)return true;
    if(!entry.first){
      entry.first=this.billboards.add({position,show:false});
      entry.first.setImage?.(entry.id,entry.canvas);
    }
    if(entry.first.setImage&&!entry.first.ready)return false;
    this.billboards.remove(entry.first);entry.first=null;
    return entry.ready=true;
  }
  // The plate with the name on it, and room for a number as wide as `room`: so one plate serves every number.
  plate(name,room,style){
    const look=STYLES[style],height=NAME_HEIGHT,plain=PAD+this.textWidth(name)+(room?GAP+this.textWidth(room):0)+PAD;
    return this.picture(`${style}:${room}:${name}`,plain,context=>{
      const outline=inset=>{
        const x0=inset,x1=plain-inset,y0=inset,y1=height-inset,r=RADIUS-inset;
        context.beginPath();context.moveTo(x0+r,y0);
        context.arcTo(x1,y0,x1,y1,r);context.arcTo(x1,y1,x0,y1,r);context.arcTo(x0,y1,x0,y0,r);context.arcTo(x0,y0,x1,y0,r);
        context.closePath();
      };
      outline(0);context.fillStyle=look.ground;context.fill();
      context.lineWidth=look.line;context.strokeStyle=look.edge;outline(look.line/2);context.stroke();
      context.fillStyle=look.name;context.fillText(name,PAD,height/2+.75);
    });
  }
  number(text,style){
    return this.picture(`number:${style}:${text}`,this.textWidth(text)+2,context=>{
      context.fillStyle=STYLES[style].number;context.fillText(text,0,NAME_HEIGHT/2+.75);
    });
  }
  picture(name,plain,paint){
    const id=`port:${this.generation}:${name}`;
    if(this.images.has(id))return this.images.get(id);
    const canvas=this.document.createElement('canvas'),context=canvas.getContext?.('2d'),height=NAME_HEIGHT;
    const view=this.document.defaultView??globalThis,ratio=Math.max(2,Math.ceil(view.devicePixelRatio||1))*this.scale;
    const entry={id,canvas,width:plain*this.scale,height:height*this.scale};
    this.images.set(id,entry);
    canvas.width=Math.round(plain*ratio);canvas.height=Math.round(height*ratio);
    if(context){
      context.scale(canvas.width/plain,canvas.height/height);
      context.font=this.font();context.textBaseline='middle';context.textAlign='left';
      paint(context);
    }
    return entry;
  }

  // ---- every picture --------------------------------------------------------
  update(frame){
    if(this.closed)return;
    if(frame.passes.render)this.place(frame);
    const {commandList}=frame,first=commandList?.length;
    this.billboards.update(frame);
    if(frame.passes.render&&!frame.passes.pick&&frame.useLogDepth!==false&&this.C.DrawCommand?.shallowClone)
      for(let i=first;i<commandList.length;i++)commandList[i]=this.lastOf(commandList[i],i-first);
  }
  // Drawn after everything else, as the rain is (Pass.OVERLAY). What the engine draws see-through it mixes by weight and
  // not in order: the lines of the routes shone through the plates, and mist lay on their letters.
  lastOf(command,index){
    const {C}=this;
    this.over??=C.RenderState.fromCache({depthTest:{enabled:false},depthMask:false,blending:C.BlendingState.ALPHA_BLEND});
    const last=this.last[index]=C.DrawCommand.shallowClone(command,this.last[index]);
    last.pass=C.Pass.OVERLAY;last.renderState=this.over;
    return last;
  }
  // Whether the camera or the picture is another than last time.
  cameraMoved(camera,canvas){
    const p=camera.positionWC,d=camera.directionWC,u=camera.upWC,f=camera.frustum;
    const now=[p.x,p.y,p.z,d.x,d.y,d.z,u.x,u.y,u.z,f.fov??f.width??0,canvas.clientWidth,canvas.clientHeight],was=this.stamp;
    this.stamp=now;
    return now.some((value,i)=>Math.abs(value-(was[i]??NaN))>(i<3?.02:1e-7)||!Number.isFinite(was[i]));
  }
  place(frame){
    const {C,scene}=this,{camera}=frame,canvas=scene.canvas,now=performance.now(),still=this.still;
    const passed=clamp(now-this.drawnAt,0,120);this.drawnAt=now;
    const width=canvas.clientWidth,height=canvas.clientHeight;
    if(this.cameraMoved(camera,canvas)){this.movedAt=now;this.rested=false;}
    const flat=frame.mode!==C.SceneMode.SCENE3D,over=cameraGroundHeight(C,{scene,camera});
    const veil=this.visible?unveiled(scene,'names'):0,near=this.near(),far=flat?Infinity:reachFor(FAR_METRES,over);
    const eye=camera.positionWC,project=C.SceneTransforms.worldToWindowCoordinates,shown=[];
    const pixel=2*Math.tan((camera.frustum.fovy??1)/2)/Math.max(1,height);
    for(const port of this.ports.values()){
      if(port.late)this.paint(port);
      const p=port.position;
      port.seen=false;port.reach=0;
      if(!p||!port.width)continue;
      const dx=eye.x-p.x,dy=eye.y-p.y,dz=eye.z-p.z,d=Math.hypot(dx,dy,dz)||1;
      const chosen=port.role!=='rest';
      port.reach=flat?1:smooth(near*.98,near*1.1,d)*(chosen?1:reachAlpha(d,far));
      if(!(port.reach>.01))continue;
      // The sine of the angle it is seen under; past the horizon there is nothing to name.
      const n=Math.hypot(p.x,p.y,p.z),rise=flat?1:(dx*p.x+dy*p.y+dz*p.z)/(d*n);
      if(rise<.012)continue;
      const at=project(scene,p,this.scratch);
      if(!at||!(at.x>-60&&at.x<width+60&&at.y>-40&&at.y<height+40))continue;
      port.at.x=at.x;port.at.y=at.y;port.flat=Math.max(3.5,port.ring*rise);port.rise=rise;port.far=d;
      const beam=flat?0:beamMetres(over,.5);
      port.beam=beam*Math.sqrt(Math.max(0,1-rise*rise))/(pixel*d);
      port.weight=WEIGHT[port.role]+Math.min(40,port.here??0);
      port.seen=true;
      if(port.shown&&!port.hidden)shown.push(port);
    }
    if(!flat)this.lookForHills(now);
    const rest=now-this.movedAt>REST_MS,look=now-this.lookedAt>WAIT_MS;
    if(rest&&now-this.askedAt>COVER_MS)this.askWhatCovers(now);
    if(rest?!this.rested||this.dirty:true){
      if(rest||look)this.lookedAt=now;
      for(const [port,side] of arrangeNames(shown,{rest,look,taken:rest?[...this.covers,...beyondTheEdge(width,height)]:[]})){
        port.on=Boolean(side);
        if(side&&side!==port.side){if(port.side&&port.alpha>.03)port.next=side;else{port.side=side;port.next=null;port.offset=null;}}
        else if(side)port.next=null;
      }
      if(rest){if(!this.rested||this.dirty)this.changed();this.rested=true;this.dirty=false;}
    }
    this.moving=false;
    for(const port of this.ports.values()){
      const wanted=port.seen&&port.shown&&!port.hidden&&port.on&&!port.next?1:0;
      port.alpha=still?wanted:wanted>port.alpha?Math.min(wanted,port.alpha+passed/NAME_FADE_MS):Math.max(wanted,port.alpha-passed/NAME_FADE_MS);
      if(port.next&&port.alpha<=.03){port.side=port.next;port.next=null;port.offset=null;this.moving=true;}
      if(port.alpha!==wanted)this.moving=true;
      this.draw(port,port.seen?port.alpha*port.reach*veil*port.faint:0,rest);
    }
    if(this.moving||!rest)scene.requestRender?.();
  }
  // A window that opens or closes is no movement of the map, and the names step out of its way all the same.
  askWhatCovers(now){
    this.askedAt=now;
    const boxes=this.taken()??[],was=this.covers;
    if(boxes.length===was.length&&boxes.every((box,i)=>['x','y','width','height'].every(side=>Math.abs(box[side]-was[i][side])<1)))return;
    this.covers=boxes;this.dirty=true;
  }
  // The plate stands on whole pixels while the map rests, so its letters are sharp.
  draw(port,alpha,rest){
    const [name,number]=port.parts,tone=Math.round(alpha*50)/50;
    if(tone!==port.tone){
      port.tone=tone;
      const colour=tone>0?this.C.Color.WHITE.withAlpha(tone):null;
      for(const part of port.parts)if(part){part.show=tone>0;if(colour)part.color=colour;}
    }
    if(!name||!(tone>0)||!port.side)return;
    const place=besideRing(port.side,port.width,port.height,port.ring,port.flat);
    let {x,y}=place;
    if(rest){x=Math.round(port.at.x+x)-port.at.x;y=Math.round(port.at.y+y)-port.at.y;}
    const last=port.offset;
    if(last&&Math.abs(last.x-x)<.02&&Math.abs(last.y-y)<.02&&last.number===Boolean(number))return;
    port.offset={x,y,number:Boolean(number)};
    name.pixelOffset=new this.C.Cartesian2(x,y);
    if(number)number.pixelOffset=new this.C.Cartesian2(x+port.numberAt,y);
  }
  // A name whose vertiport stands behind a hill goes with it. Asked of the loaded ground, one vertiport a picture, and
  // only in a low view: from above no hill here is steep enough.
  lookForHills(now){
    const list=[...this.ports.values()];
    if(!list.length)return;
    for(let n=0;n<list.length;n++){
      const port=list[this.sight=(this.sight+1)%list.length];
      if(port.hidden&&!(port.rise<.3))port.hidden=false;
      if(!port.seen||!(port.rise<.3)||now-(port.lookedAt??-Infinity)<400)continue;
      port.lookedAt=now;
      const hidden=this.behindHill(port);
      if(hidden!==port.hidden){port.hidden=hidden;this.dirty=true;}
      return;
    }
  }
  behindHill(port){
    const {C,scene}=this,p=port.position,eye=scene.camera.positionWC,globe=scene.globe;
    if(!globe?.getHeight)return false;
    const dx=eye.x-p.x,dy=eye.y-p.y,dz=eye.z-p.z;
    for(const metres of [700,1300,2100,3200,4800,7000,10000,14000]){
      const t=metres/port.far;
      if(t>.8)break;
      const at=C.Cartesian3.fromElements(p.x+dx*t,p.y+dy*t,p.z+dz*t,this.top);
      const place=C.Cartographic.fromCartesian(at,C.Ellipsoid.WGS84,this.carto);
      const ground=place&&globe.getHeight(place);
      if(Number.isFinite(ground)&&ground>place.height+25)return true;
    }
    return false;
  }
  // Where plates lie on the screen now (CSS px, from the upper left corner), for whatever else is written there.
  boxes(){
    const list=[];
    for(const port of this.ports.values()){
      if(!port.seen||!port.on||!port.side||!(port.alpha>.05))continue;
      const place=besideRing(port.side,port.width,port.height,port.ring,port.flat);
      list.push({id:port.id,x:port.at.x+place.x,y:port.at.y+place.y,width:port.width,height:port.height});
    }
    return list;
  }
  release(){
    if(this.closed)return;
    this.closed=true;this.ports.clear();
    if(!this.billboards.isDestroyed?.())this.billboards.destroy();
  }
  destroy(){
    if(this.closed)return;
    this.scene.primitives.remove(this.primitive);this.release();
  }
}
