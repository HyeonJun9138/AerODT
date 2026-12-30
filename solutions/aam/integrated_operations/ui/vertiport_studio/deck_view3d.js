// A light 3D look at the deck being drawn, for judging the arrangement, not for
// engineering: a painter's-algorithm canvas with an orbiting camera. World axes
// are x east, y north, z up, in metres. `sceneOf` and `project` are pure, so the
// geometry is testable without a canvas.
import {boundsOf,dimensionsFor,pointsOf,bearingPoint} from './design_model.js';
import {APPROACH_D,HOLD_OFFSET_D,flightPose} from './playback.js';
import {aircraftVisualFor,aircraftScale} from './aircraft_visuals.js';
import {interiorText} from '../../../../../platform/web/shell/interior_language.js';

const RAD=Math.PI/180;
export const DEFAULT_CAMERA=Object.freeze({yaw:35,pitch:32,zoom:1});
export const VIEWS=Object.freeze({iso:{label:'사선',heading:35,pitch:-32},top:{label:'위',heading:0,pitch:-89.5},side:{label:'옆',heading:0,pitch:-9}});
export const DECK_CONTROLS='왼쪽 드래그로 회전, 오른쪽 드래그로 이동, 휠로 확대와 축소';

// Both renderers use the same screen-plane pan, including in a nearly side-on view.
export class DeckCamera{
  constructor(canvas,redraw){
    Object.assign(this,DEFAULT_CAMERA);
    this.offset=[0,0,0];this.metresPerPixel=1;
    let drag=null;
    const down=event=>{
      if(drag||![0,2].includes(event.button))return;
      event.preventDefault();canvas.setPointerCapture?.(event.pointerId);
      drag={id:event.pointerId,pan:event.button===2,x:event.clientX,y:event.clientY};
    };
    const move=event=>{
      if(!drag||event.pointerId!==drag.id)return;
      const dx=event.clientX-drag.x,dy=event.clientY-drag.y;
      drag.x=event.clientX;drag.y=event.clientY;
      if(drag.pan){
        const yaw=this.yaw*RAD,pitch=this.pitch*RAD,s=this.metresPerPixel;
        this.offset[0]+=s*(-dx*Math.cos(yaw)+dy*Math.sin(yaw)*Math.sin(pitch));
        this.offset[1]+=s*( dx*Math.sin(yaw)+dy*Math.cos(yaw)*Math.sin(pitch));
        this.offset[2]+=s*dy*Math.cos(pitch);
      }else{
        this.yaw=(this.yaw+dx*.4)%360;this.pitch=Math.max(4,Math.min(89.5,this.pitch+dy*.3));
      }
      redraw();
    };
    const end=event=>{if(drag?.id===event.pointerId)drag=null;};
    const wheel=event=>{
      event.preventDefault();
      const unit=event.deltaMode===1?16:event.deltaMode===2?canvas.clientHeight:1;
      const delta=Math.max(-320,Math.min(320,event.deltaY*unit));
      this.zoom=Math.max(.2,Math.min(6,this.zoom*Math.exp(-delta*.0015)));redraw();
    };
    const listeners={pointerdown:down,pointermove:move,pointerup:end,pointercancel:end,lostpointercapture:end,
      contextmenu:event=>event.preventDefault(),wheel};
    for(const [name,fn] of Object.entries(listeners))canvas.addEventListener(name,fn,{passive:false});
    this.detach=()=>{for(const [name,fn] of Object.entries(listeners))canvas.removeEventListener(name,fn);};
  }
  preset(id){
    const view=VIEWS[id]??VIEWS.iso;
    this.yaw=view.heading;this.pitch=-view.pitch;this.offset.fill(0);
  }
}
export const deckElevation=design=>design.deck_height_m??1;
export const heightAboveDeck=(craft,d)=>Math.max(0,craft.height??0)*d*2.6;
export function flightGuide(fato,d,inbound,z){
  return Array.from({length:17},(_,index)=>{
    const pose=flightPose(fato,d,inbound,inbound?1-index/16:index/16);
    return [pose.x,pose.y,z+.12+heightAboveDeck(pose,d)];
  });
}

// Frame the same airspace throughout a replay so that landing, departing and
// holding aircraft can enter or leave without pulling the camera around. With the
// vertiport the map would draw (`layout`, POST /layout), its deck edge, which stands
// wider than the pads, is framed too: the drawn building never runs off the view.
export function framePoints(design,replay=false,layout=null){
  const [x0,y0,x1,y1]=boundsOf(design),z=deckElevation(design),d=design.vehicle_d_m;
  const points=[[x0,y0,z],[x0,y1,z],[x1,y0,z],[x1,y1,z],[x0,y0,0],[x0,y1,0],[x1,y0,0],[x1,y1,0]];
  const built=layout?.bounds_m;
  if([built?.min?.[0],built?.min?.[1],built?.max?.[0],built?.max?.[1]].every(Number.isFinite))
    for(const x of [built.min[0],built.max[0]])for(const y of [built.min[1],built.max[1]])points.push([x,y,z],[x,y,0]);
  const envelope=(x,y,h)=>{
    for(const dx of [-.5,.5])for(const dy of [-.5,.5])points.push([x+d*dx,y+d*dy,z+h+d*.36]);
  };
  for(const f of design.fatos){
    if(f.role!=='landing')envelope(...bearingPoint(f,f.departure_deg,APPROACH_D*d),2.6*d);
    if(f.role!=='takeoff'){
      const [x,y]=bearingPoint(f,f.approach_deg,APPROACH_D*d);
      const entrance=flightPose(f,d,true,1);
      envelope(entrance.x,entrance.y,2.6*d);
      if(replay)envelope(...bearingPoint({x,y},f.approach_deg+90,HOLD_OFFSET_D*d),2.6*d);
    }
  }
  return points;
}

// Camera space: x right, y into the screen, z up. Returns screen x, y and depth.
function cameraSpace(point,camera,centre){
  const [x,y,z]=[point[0]-centre[0],point[1]-centre[1],point[2]-centre[2]];
  const yaw=camera.yaw*RAD,pitch=camera.pitch*RAD;
  const rx=x*Math.cos(yaw)-y*Math.sin(yaw),ry=x*Math.sin(yaw)+y*Math.cos(yaw);
  // The camera looks along +y tilted down by `pitch`: forward (0, cos, -sin), up (0, sin, cos).
  const depth=ry*Math.cos(pitch)-z*Math.sin(pitch),up=ry*Math.sin(pitch)+z*Math.cos(pitch);
  return [rx,up,depth];
}
export function project(point,camera,view){
  const [rx,up,depth]=cameraSpace(point,camera,view.centre);
  const scale=view.focal*camera.zoom/(view.range+depth);
  return [view.width/2+rx*scale,view.height/2-up*scale,depth];
}
// The tangents of the view's half angles across and up. Cesium's perspective fov spans the longer side of the view, so
// a box taller than wide has the full angle up and a narrower one across (and the other way round when wide).
export function halfAngles(width,height,fov=Math.PI/3){
  const t=Math.tan(fov/2),long=Math.max(width,height,1);
  return {across:t*width/long,up:t*height/long};
}
// How much of each half angle the framed points may fill.
const FILL=.86;
// The view that frames every point: its centre is the middle of their bounds, and it stands back far enough that each
// point is inside both the horizontal and the vertical angle, whatever the shape of the box.
// `cover`: what of the box the floating panels cover, in pixels from each edge (never more than half of it each way is
// given up). The points are framed into the rest, and `shift` says how far the middle of that rest lies from the middle
// of the box (pixels right and down); aimOf() turns it into the point the camera looks at.
export function viewOf(design,width,height,{replay=false,camera=DEFAULT_CAMERA,points=framePoints(design,replay),fov=Math.PI/3,cover=null}={}){
  const centre=[0,1,2].map(i=>{
    const values=points.map(p=>p[i]);return (Math.min(...values)+Math.max(...values))/2;
  });
  const {across,up}=halfAngles(width,height,fov);
  // Pixels are square: one focal length in pixels serves both directions.
  const focal=width*.5/across;
  const give=(whole,a=0,b=0)=>{a=Math.max(0,a||0);b=Math.max(0,b||0);const k=a+b>whole*.5?whole*.5/(a+b):1;return [a*k,b*k];};
  const [left,right]=give(width,cover?.left,cover?.right),[top,bottom]=give(height,cover?.top,cover?.bottom);
  const shift={x:(left-right)/2,y:(top-bottom)/2};
  // Each point inside the angles of the part left in sight, as seen from a camera set off towards it (so nearer and
  // farther points keep their places too).
  const wide=across*(width-left-right)/width*FILL,high=up*(height-top-bottom)/height*FILL,ex=shift.x/focal,ey=shift.y/focal;
  const range=Math.max(6,...points.map(p=>{
    const [x,y,depth]=cameraSpace(p,camera,centre);
    return Math.max(Math.abs(x-ex*depth)/wide,Math.abs(y+ey*depth)/high)-depth;
  }));
  return {centre,width,height,focal,range,shift};
}
// The point the camera looks at, `range` metres away, for the framed middle to stand `view.shift` pixels from the middle
// of the box: set off in the screen's plane (camera.pitch is degrees down, as DeckCamera keeps it).
export function aimOf(view,camera,range=view.range){
  const yaw=camera.yaw*RAD,pitch=camera.pitch*RAD,[x,y,z]=view.centre;
  const a=(view.shift?.x??0)*range/view.focal,b=(view.shift?.y??0)*range/view.focal;
  return [x-a*Math.cos(yaw)+b*Math.sin(yaw)*Math.sin(pitch),y+a*Math.sin(yaw)+b*Math.cos(yaw)*Math.sin(pitch),z+b*Math.cos(pitch)];
}
// The least pitch (degrees down) that keeps a camera `range` metres from a target at height `z` at least at `floor`:
// above the deck, so it never looks at the deck from below whatever the box, the zoom or the pan.
export function abovePitch(z,range,floor){
  const s=(floor-z)/Math.max(range,1e-6);
  return s<=-1?-90:s>=1?89.5:Math.min(89.5,Math.asin(s)/RAD);
}
// How far over the deck's surface the camera stays.
export const DECK_CLEARANCE_M=2;
const ring=(cx,cy,r,z,n=28)=>Array.from({length:n},(_,i)=>[cx+Math.cos(i/n*2*Math.PI)*r,cy+Math.sin(i/n*2*Math.PI)*r,z]);
function box(cx,cy,z0,w,d,h,heading=0){
  const c=Math.cos(-heading*RAD),s=Math.sin(-heading*RAD);
  const corner=(dx,dy,z)=>[cx+dx*c-dy*s,cy+dx*s+dy*c,z];
  const b=[[-w/2,-d/2],[w/2,-d/2],[w/2,d/2],[-w/2,d/2]];
  const low=b.map(([dx,dy])=>corner(dx,dy,z0)),high=b.map(([dx,dy])=>corner(dx,dy,z0+h));
  const faces=[{points:high,shade:1}];
  for(let i=0;i<4;i++){const j=(i+1)%4;faces.push({points:[low[i],low[j],high[j],high[i]],shade:i%2?.78:.62});}
  return faces;
}


// Everything to draw, as layered faces and lines. Layers paint in order; faces
// inside a layer are sorted far to near by the caller.
export function sceneOf(design,{aircraft=[],checks=[],selected=null,planImage=false}={}){
  const dims=dimensionsFor(design.vehicle_d_m),[x0,y0,x1,y1]=boundsOf(design,dims);
  const shown=deckElevation(design);
  const z=shown,items=[],points=pointsOf(design);
  const flagged=new Set(checks.flatMap(item=>item.ids??[]));
  const rect=(a,b,c,d,zz)=>[[a,b,zz],[c,b,zz],[c,d,zz],[a,d,zz]];
  const pad=Math.max(x1-x0,y1-y0)*.45;
  items.push({layer:0,kind:'face',role:'ground',points:rect(x0-pad,y0-pad,x1+pad,y1+pad,0)});
  if(design.style==='rooftop'){
    for(const face of box((x0+x1)/2,(y0+y1)/2,0,x1-x0-4,y1-y0-4,shown-.6))items.push({layer:1,kind:'face',role:'building',...face});
  }else if(design.style==='elevated'){
    for(const [cx,cy] of [[x0+6,y0+6],[x1-6,y0+6],[x1-6,y1-6],[x0+6,y1-6],[(x0+x1)/2,(y0+y1)/2]])
      for(const face of box(cx,cy,0,3,3,shown-.6))items.push({layer:1,kind:'face',role:'pillar',...face});
  }
  for(const face of box((x0+x1)/2,(y0+y1)/2,Math.max(0,shown-.6),x1-x0,y1-y0,.6).slice(1))items.push({layer:2,kind:'face',role:'deck-side',...face});
  items.push({layer:3,kind:'face',role:'deck',points:rect(x0,y0,x1,y1,z)});
  for(const link of design.links){
    const a=points.get(link.from),b=points.get(link.to);if(!a||!b)continue;
    const length=Math.hypot(b.x-a.x,b.y-a.y)||1,nx=-(b.y-a.y)/length*dims.taxiway_width_m/2,ny=(b.x-a.x)/length*dims.taxiway_width_m/2;
    items.push({layer:4,kind:'face',role:'taxiway',id:link.id,selected:selected===link.id,
      points:[[a.x+nx,a.y+ny,z+.02],[b.x+nx,b.y+ny,z+.02],[b.x-nx,b.y-ny,z+.02],[a.x-nx,a.y-ny,z+.02]]});
    items.push({layer:5,kind:'line',role:'centreline',points:[[a.x,a.y,z+.04],[b.x,b.y,z+.04]]});
  }
  for(const fato of design.fatos){
    const mark=flagged.has(fato.id);
    items.push({layer:6,kind:'line',role:'safety',closed:true,points:ring(fato.x,fato.y,dims.fato_radius_m+dims.safety_margin_m,z+.05,40)});
    items.push({layer:6,kind:'face',role:'fato',id:fato.id,flagged:mark,selected:selected===fato.id,points:ring(fato.x,fato.y,dims.fato_radius_m,z+.06,40)});
    items.push({layer:7,kind:'line',role:'tlof',closed:true,points:ring(fato.x,fato.y,dims.tlof_radius_m,z+.08,32)});
    items.push({layer:8,kind:'label',text:fato.id,at:[fato.x,fato.y,z+.1]});
    if(fato.role!=='takeoff'){
      items.push({layer:9,kind:'line',role:'approach',arrow:true,points:flightGuide(fato,design.vehicle_d_m,true,z)});
    }
    if(fato.role!=='landing'){
      items.push({layer:9,kind:'line',role:'departure',arrow:true,points:flightGuide(fato,design.vehicle_d_m,false,z)});
    }
  }
  for(const stand of design.stands){
    items.push({layer:6,kind:'face',role:'stand',id:stand.id,flagged:flagged.has(stand.id),selected:selected===stand.id,
      points:ring(stand.x,stand.y,dims.gate_radius_m,z+.06,32)});
    items.push({layer:8,kind:'label',text:stand.id,at:[stand.x,stand.y,z+.1]});
    if(stand.charger)for(const face of box(stand.x+dims.gate_radius_m*.82,stand.y-dims.gate_radius_m*.82,z,1.6,1.6,2.4))
      items.push({layer:10,kind:'face',role:'charger',...face});
  }
  for(const node of design.nodes)items.push({layer:7,kind:'face',role:'node',selected:selected===node.id,points:ring(node.x,node.y,1.1,z+.07,10)});
  const d=design.vehicle_d_m;
  for(const craft of aircraft){
    const visual=aircraftVisualFor(craft.id),scale=aircraftScale(visual,d);
    const altitude=heightAboveDeck(craft,d),skid=z+.02+altitude,mid=visual.height/2;
    const surface=craft.x>=x0&&craft.x<=x1&&craft.y>=y0&&craft.y<=y1?z:0;
    if(altitude>.5){
      items.push({layer:9,kind:'face',role:'shadow',points:ring(craft.x,craft.y,d*.28,surface+.09,16)});
      items.push({layer:9,kind:'line',role:'height',points:[[craft.x,craft.y,surface+.12],[craft.x,craft.y,skid]]});
      items.push({layer:11,kind:'height',text:`${craft.id} ${Math.round(altitude)} m`,at:[craft.x,craft.y,skid+d*.4]});
    }
    const heading=craft.heading??0,h=heading*RAD,c=Math.cos(h),s=Math.sin(h);
    const world=([x,y,up])=>[craft.x+(x*c+y*s)*scale,craft.y+(y*c-x*s)*scale,skid+up*scale];
    const {left,top,width,height}=visual.frame;
    const item={id:craft.id,role:'aircraft',visual,layer:10,heading,at:world([0,0,mid]),skid,extent:visual.atlasExtent*scale};
    if(planImage)items.push({...item,kind:'image',points:[[left,-top,mid],[left+width,-top,mid],[left,-top-height,mid]].map(world)});
    else items.push({...item,kind:'aircraft'});
  }
  return items;
}

const FALLBACK={ground:'#11181d',deck:'#2a363e',side:'#1c262c',taxi:'#39474f',line:'#8fa2ad',fato:'#35566b',stand:'#3d4a52',
  text:'#e8eef2',accent:'#45bdf2',ok:'#3fb37f',caution:'#e2b23c',danger:'#e5604d',building:'#222c33'};
function palette(node){
  const style=globalThis.getComputedStyle?.(node),read=(name,fallback)=>style?.getPropertyValue(name)?.trim()||fallback;
  return {ground:read('--vs-ground',FALLBACK.ground),deck:read('--vs-deck',FALLBACK.deck),side:read('--vs-deck-side',FALLBACK.side),
    taxi:read('--vs-taxi',FALLBACK.taxi),line:read('--vs-line',FALLBACK.line),fato:read('--vs-fato',FALLBACK.fato),
    stand:read('--vs-stand',FALLBACK.stand),text:read('--adt-color-text-1',FALLBACK.text),accent:read('--adt-color-accent',FALLBACK.accent),
    ok:read('--adt-color-status-ok',FALLBACK.ok),caution:read('--adt-color-status-caution',FALLBACK.caution),
    danger:read('--adt-color-status-danger',FALLBACK.danger),building:read('--vs-building',FALLBACK.building)};
}
export class DeckView3d{
  constructor({canvas,window:win=globalThis.window}){
    Object.assign(this,{canvas,window:win});
    this.camera=new DeckCamera(canvas,()=>this.request());this.design=null;this.options={};this.frame=null;this.images=new Map();
    this.hover=event=>{
      if(event.buttons)return;
      const hit=this.hitAreas?.findLast(({x,y,r})=>Math.hypot(x-event.offsetX,y-event.offsetY)<=r);
      this.canvas.title=hit?.text??'';
    };
    canvas.addEventListener('pointermove',this.hover);
  }
  setView(id){
    this.preset=id;this.camera.preset(id);this.request();
  }
  set(design,options={}){this.design=design;this.options=options;this.request();}
  request(){
    if(this.frame!=null||this.canvas.ownerDocument?.hidden)return;
    const raf=this.window?.requestAnimationFrame?.bind(this.window)??(fn=>setTimeout(fn,16));
    this.frame=raf(()=>{this.frame=null;this.draw();});
  }
  draw(){
    const canvas=this.canvas,design=this.design;if(!design||!canvas.getContext)return;
    const ratio=this.window?.devicePixelRatio||1,width=canvas.clientWidth??canvas.width,height=canvas.clientHeight??canvas.height;
    if(!width||!height)return;
    if(canvas.width!==Math.round(width*ratio)||canvas.height!==Math.round(height*ratio)){canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);}
    const preset=VIEWS[this.preset]??VIEWS.iso;
    const g=canvas.getContext('2d'),colours=palette(canvas),view=viewOf(design,width,height,{camera:{yaw:preset.heading,pitch:-preset.pitch},replay:this.options.replay});
    this.camera.metresPerPixel=view.range/(view.focal*this.camera.zoom);
    view.centre=view.centre.map((v,i)=>v+this.camera.offset[i]);
    g.setTransform(ratio,0,0,ratio,0,0);g.clearRect(0,0,width,height);
    const planImage=this.camera.pitch>70;
    this.hitAreas=[];
    const items=sceneOf(design,{...this.options,planImage}).map(item=>{
      const pts=(item.points??[item.at]).map(p=>project(p,this.camera,view));
      return {...item,screen:pts,depth:pts.reduce((sum,p)=>sum+p[2],0)/pts.length};
    }).sort((a,b)=>a.layer-b.layer||b.depth-a.depth);
    const path=(pts,closed)=>{g.beginPath();pts.forEach(([x,y],i)=>i?g.lineTo(x,y):g.moveTo(x,y));if(closed)g.closePath();};
    const shade=(colour,amount)=>{g.fillStyle=colour;g.fill();if(amount<1){g.fillStyle=`rgba(0,0,0,${(1-amount)*.55})`;g.fill();}};
    for(const item of items){
      if(item.kind==='face'){
        path(item.screen,true);
        const fill={ground:colours.ground,building:colours.building,pillar:colours.building,'deck-side':colours.side,deck:colours.deck,
          taxiway:colours.taxi,fato:colours.fato,stand:colours.stand,node:colours.line,charger:colours.ok,shadow:'rgba(0,0,0,.28)'}[item.role];
        shade(fill,item.shade??1);
        if(item.role==='fato'||item.role==='stand'||item.selected){
          g.lineWidth=item.selected?2.2:1.2;g.strokeStyle=item.selected?colours.accent:item.flagged?colours.caution:colours.line;g.stroke();
        }
      }else if(item.kind==='line'){
        path(item.screen,item.closed);
        g.lineWidth=item.role==='approach'||item.role==='departure'?1.8:1;
        g.setLineDash(item.role==='safety'||item.role==='centreline'||item.role==='height'?[4,4]:item.role==='approach'?[7,5]:[]);
        g.strokeStyle={approach:colours.caution,departure:colours.ok,tlof:colours.text,safety:colours.line,centreline:colours.line}[item.role]??colours.line;
        g.globalAlpha=item.role==='centreline'?.55:1;g.stroke();g.setLineDash([]);g.globalAlpha=1;
        if(item.arrow){
          const [a,b]=item.screen.slice(-2),angle=Math.atan2(b[1]-a[1],b[0]-a[0]);
          g.beginPath();g.moveTo(b[0],b[1]);g.lineTo(b[0]-9*Math.cos(angle-.4),b[1]-9*Math.sin(angle-.4));
          g.lineTo(b[0]-9*Math.cos(angle+.4),b[1]-9*Math.sin(angle+.4));g.closePath();g.fillStyle=g.strokeStyle;g.fill();
        }
      }else if(item.role==='aircraft'){
        const url=planImage?item.visual.plan:item.visual.views;
        if(!this.images.has(url)&&this.window?.Image){
          const image=new this.window.Image();image.onload=()=>this.request();this.images.set(url,image);image.src=url;
        }
        const image=this.images.get(url),[x,y]=project(item.at,this.camera,view);
        const yaw=this.camera.yaw*RAD;
        const [edge]=project([item.at[0]+item.extent*Math.cos(yaw),item.at[1]-item.extent*Math.sin(yaw),item.at[2]],this.camera,view);
        const size=Math.abs(edge-x);
        this.hitAreas.push({x,y,r:Math.max(5,size*.36),text:`${item.id} (${item.visual.name})`});
        if(!image?.naturalWidth){
          g.fillStyle=colours.text;g.textAlign='center';g.fillText(interiorText(item.visual.name),x,y);
        }else if(planImage){
          const [[ax,ay],[rx,ry],[bx,by]]=item.screen;
          g.save();g.transform(rx-ax,ry-ay,bx-ax,by-ay,ax,ay);g.drawImage(image,0,0,1,1);g.restore();
        }else{
          const direction=((Math.round((this.camera.yaw-item.heading)/30)%12)+12)%12;
          const row=this.camera.pitch<24?0:this.camera.pitch<49?1:2,cell=image.naturalWidth/12;
          g.drawImage(image,direction*cell,row*cell,cell,cell,x-size/2,y-size/2,size,size);
        }
      }else if(item.kind==='label'||item.kind==='height'){
        g.font='600 11px system-ui,sans-serif';g.textAlign='center';g.textBaseline='middle';g.fillStyle=colours.text;
        const [x,y]=item.screen[0],offset=item.kind==='height'?9:0;
        if(offset){g.strokeStyle=colours.ground;g.lineWidth=3;g.strokeText(item.text,x,y-offset);}
        g.fillText(item.text,x,y-offset);
      }
    }
  }
  destroy(){
    for(const image of this.images.values())image.onload=null;
    this.canvas.removeEventListener('pointermove',this.hover);
    this.camera.detach();
    if(this.frame!=null){if(this.window?.cancelAnimationFrame)this.window.cancelAnimationFrame(this.frame);else clearTimeout(this.frame);}this.frame=null;
  }
}
