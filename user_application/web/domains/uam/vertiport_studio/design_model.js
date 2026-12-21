// The drawing the vertiport studio edits: FATOs, stands and junctions placed in
// local metres (x east, y north) and the taxi links between them. Every edit
// returns a new design, so undo is a list of earlier designs. The server
// validates the same shape (model_library/vertiport_design.py) and derives the
// pad sizes from the design aircraft's D-value; nothing here stores a size.

export const FATO_ROLES=Object.freeze({both:'이착륙',landing:'착륙',takeoff:'이륙'});
export const STYLES=Object.freeze({ground:'지상형',elevated:'고가형',rooftop:'옥상형'});
export const KINDS=Object.freeze({fato:'fatos',stand:'stands',node:'nodes'});
const PREFIX=Object.freeze({fato:'F',stand:'G',node:'J',link:'E'});

export function emptyDesign(name='새 버티포트'){
  return {schema_version:1,name,style:'ground',vehicle_d_m:12,deck_height_m:1,fatos:[],stands:[],nodes:[],links:[]};
}
export const cloneDesign=design=>JSON.parse(JSON.stringify(design));
export const snap=(value,grid=1)=>grid>0?Math.round(value/grid)*grid:value;
const round2=value=>Math.round(value*100)/100;

// Pad sizes as the server derives them (vertiport_layout.dimensions_for).
export function dimensionsFor(vehicleD){
  const d=Number(vehicleD)||12,undercarriage=.35*d;
  return {vehicle_d_m:d,fato_radius_m:round2(.75*d),tlof_radius_m:round2(.415*d),safety_margin_m:round2(Math.max(.25*d,3)),
    gate_radius_m:round2(.6*d),taxiway_width_m:round2(2*undercarriage),platform_margin_m:5};
}

export function nextId(design,kind){
  const prefix=PREFIX[kind],used=kind==='link'?design.links:[...design.fatos,...design.stands,...design.nodes];
  const numbers=used.map(item=>new RegExp(`^${prefix}(\\d+)$`).exec(item.id)).filter(Boolean).map(match=>Number(match[1]));
  return `${prefix}${Math.max(0,...numbers)+1}`;
}
export function findItem(design,id){
  for(const [kind,key] of Object.entries(KINDS)){
    const item=design[key].find(entry=>entry.id===id);if(item)return {kind,item};
  }
  const link=design.links.find(entry=>entry.id===id);
  return link?{kind:'link',item:link}:null;
}
export function pointsOf(design){
  const points=new Map();
  for(const [kind,key] of Object.entries(KINDS))for(const item of design[key])points.set(item.id,{id:item.id,kind,x:item.x,y:item.y});
  return points;
}
export function addItem(design,kind,x,y){
  const next=cloneDesign(design),id=nextId(next,kind),at={id,x:round2(x),y:round2(y)};
  if(kind==='fato'){
    // Arrivals and departures start out on the side facing away from the stands.
    const stands=next.stands,cx=stands.length?stands.reduce((s,i)=>s+i.x,0)/stands.length:at.x,cy=stands.length?stands.reduce((s,i)=>s+i.y,0)/stands.length:at.y-1;
    const outward=Math.round(((Math.atan2(at.x-cx,at.y-cy)*180/Math.PI)+360)%360);
    next.fatos.push({...at,role:'both',approach_deg:outward,departure_deg:outward});
  }else if(kind==='stand')next.stands.push({...at,charger:true});
  else next.nodes.push(at);
  return {design:next,id};
}
export function linked(design,a,b){return design.links.some(l=>(l.from===a&&l.to===b)||(l.from===b&&l.to===a));}
export function addLink(design,from,to){
  const points=pointsOf(design);
  if(from===to||!points.has(from)||!points.has(to)||linked(design,from,to))return {design,id:null};
  const next=cloneDesign(design),id=nextId(next,'link');
  next.links.push({id,from,to,direction:'both'});
  return {design:next,id};
}
export function moveItem(design,id,x,y){
  const next=cloneDesign(design),found=findItem(next,id);
  if(!found||found.kind==='link')return design;
  found.item.x=round2(x);found.item.y=round2(y);return next;
}
export function updateItem(design,id,changes){
  const next=cloneDesign(design),found=findItem(next,id);
  if(!found)return design;
  Object.assign(found.item,changes);return next;
}
export function removeItem(design,id){
  const found=findItem(design,id);if(!found)return design;
  const next=cloneDesign(design);
  if(found.kind==='link')next.links=next.links.filter(link=>link.id!==id);
  else{
    next[KINDS[found.kind]]=next[KINDS[found.kind]].filter(item=>item.id!==id);
    if(found.kind==='stand' && next.carrier_count>next.stands.length)delete next.carrier_count;
    next.links=next.links.filter(link=>link.from!==id&&link.to!==id);
  }
  return next;
}
export function boundsOf(design,dims=dimensionsFor(design.vehicle_d_m)){
  const boxes=[...design.fatos.map(i=>[i.x,i.y,dims.fato_radius_m+dims.safety_margin_m]),
    ...design.stands.map(i=>[i.x,i.y,dims.gate_radius_m]),...design.nodes.map(i=>[i.x,i.y,dims.taxiway_width_m/2])];
  if(!boxes.length)return [-30,-30,30,30];
  const m=dims.platform_margin_m;
  return [Math.min(...boxes.map(([x,,r])=>x-r))-m,Math.min(...boxes.map(([,y,r])=>y-r))-m,
    Math.max(...boxes.map(([x,,r])=>x+r))+m,Math.max(...boxes.map(([,y,r])=>y+r))+m];
}
function segmentDistance(px,py,ax,ay,bx,by){
  const dx=bx-ax,dy=by-ay,length=dx*dx+dy*dy;
  const t=length?Math.max(0,Math.min(1,((px-ax)*dx+(py-ay)*dy)/length)):0;
  return Math.hypot(px-ax-t*dx,py-ay-t*dy);
}
// What lies under a point: pads and nodes win over the links beneath them.
export function hitTest(design,x,y,{tolerance=1.5,dims=dimensionsFor(design.vehicle_d_m)}={}){
  let best=null;
  const consider=(id,kind,distance,reach)=>{if(distance<=reach&&(!best||distance<best.distance))best={id,kind,distance};};
  for(const item of design.nodes)consider(item.id,'node',Math.hypot(x-item.x,y-item.y),Math.max(tolerance,2.5));
  if(best)return best;
  for(const item of design.fatos)consider(item.id,'fato',Math.hypot(x-item.x,y-item.y),dims.fato_radius_m);
  for(const item of design.stands)consider(item.id,'stand',Math.hypot(x-item.x,y-item.y),dims.gate_radius_m);
  if(best)return best;
  const points=pointsOf(design);
  for(const link of design.links){
    const a=points.get(link.from),b=points.get(link.to);
    consider(link.id,'link',segmentDistance(x,y,a.x,a.y,b.x,b.y),Math.max(tolerance,dims.taxiway_width_m/4));
  }
  return best;
}
export const bearingPoint=(item,bearing,distance)=>{
  const r=bearing*Math.PI/180;return [item.x+Math.sin(r)*distance,item.y+Math.cos(r)*distance];
};
export function countsOf(design){
  return {fatos:design.fatos.length,stands:design.stands.length,nodes:design.nodes.length,links:design.links.length,
    chargers:design.stands.filter(stand=>stand.charger).length};
}

// Undo and redo over whole designs. A drag records one step, not one per pixel.
export class History{
  constructor(design,limit=100){this.past=[];this.future=[];this.present=design;this.limit=limit;}
  commit(design){
    if(design===this.present)return design;
    this.past.push(this.present);if(this.past.length>this.limit)this.past.shift();
    this.future=[];this.present=design;return design;
  }
  // Replace the present without a step, for the frames of a drag in progress.
  preview(design){this.present=design;return design;}
  reset(design){this.past=[];this.future=[];this.present=design;return design;}
  get canUndo(){return this.past.length>0;}
  get canRedo(){return this.future.length>0;}
  undo(){if(!this.canUndo)return this.present;this.future.push(this.present);this.present=this.past.pop();return this.present;}
  redo(){if(!this.canRedo)return this.present;this.past.push(this.present);this.present=this.future.pop();return this.present;}
}

// While dragging: line a point up with the others. A coordinate within
// `tolerance` of another item's takes that item's, and the lines it lined up
// with are returned so the board can show them.
export function alignSnap(design,id,x,y,tolerance=1.2){
  const others=[...design.fatos,...design.stands,...design.nodes].filter(item=>item.id!==id),guides=[];
  let sx=x,sy=y,bestX=Infinity,bestY=Infinity;
  for(const other of others){
    if(Math.abs(other.x-x)<=tolerance&&Math.abs(other.x-x)<bestX){bestX=Math.abs(other.x-x);sx=other.x;}
    if(Math.abs(other.y-y)<=tolerance&&Math.abs(other.y-y)<bestY){bestY=Math.abs(other.y-y);sy=other.y;}
  }
  if(bestX<Infinity){
    const mates=others.filter(o=>o.x===sx);
    guides.push({axis:'x',value:sx,from:Math.min(sy,...mates.map(o=>o.y)),to:Math.max(sy,...mates.map(o=>o.y))});
  }
  if(bestY<Infinity){
    const mates=others.filter(o=>o.y===sy);
    guides.push({axis:'y',value:sy,from:Math.min(sx,...mates.map(o=>o.x)),to:Math.max(sx,...mates.map(o=>o.x))});
  }
  return {x:sx,y:sy,guides};
}
// A copy of a pad or node one pitch to the east, with its settings but none of its links.
export function duplicateItem(design,id,dims=dimensionsFor(design.vehicle_d_m)){
  const found=findItem(design,id);if(!found||found.kind==='link')return {design,id:null};
  const pitch=found.kind==='fato'?2*(dims.fato_radius_m+dims.safety_margin_m):found.kind==='stand'?2*dims.gate_radius_m+6:10;
  const made=addItem(design,found.kind,found.item.x+pitch,found.item.y),{id:_,x,y,...settings}=found.item;
  return {design:updateItem(made.design,made.id,settings),id:made.id};
}
// The pad closest to a pad, edge to edge: {id, gap_m, from:[x,y], to:[x,y]} or null.
export function nearestGap(design,id,dims=dimensionsFor(design.vehicle_d_m)){
  const radius=item=>design.fatos.includes(item)?dims.fato_radius_m:dims.gate_radius_m;
  const pads=[...design.fatos,...design.stands],self=pads.find(item=>item.id===id);
  if(!self)return null;
  let best=null;
  for(const other of pads){
    if(other===self)continue;
    const d=Math.hypot(other.x-self.x,other.y-self.y),gap=d-radius(self)-radius(other);
    if(!best||gap<best.gap_m){
      const ux=d?(other.x-self.x)/d:1,uy=d?(other.y-self.y)/d:0;
      best={id:other.id,gap_m:Math.round(gap*10)/10,from:[self.x+ux*radius(self),self.y+uy*radius(self)],
        to:[other.x-ux*radius(other),other.y-uy*radius(other)]};
    }
  }
  return best;
}
