// The route network the route studio edits: vertiports, waypoints and links in
// the stored shape (C leaves a FATO, F is a cruise corridor flown both ways, G
// arrives at a FATO; a FATO end is `fato:<vertiport>:<fato>`). Every edit returns
// a new network. What makes drawing quick:
//   - a vertiport placed on the map gets its departure point and arrival point
//     by itself, on its departure and approach bearings, already linked (C, G);
//   - the two points are joined, so traffic for elsewhere passes without landing;
//   - joining two vertiports makes the two cruise links between them in one go;
//     joining a vertiport to a waypoint links both of its points to it.
// The server validates the same shape (model_library/route_design.py).
import {History} from '../vertiport_studio/design_model.js';
export {History};

const EARTH_M=6371008.8,RAD=Math.PI/180;
export const FIX_DISTANCE_M=1500;
export const SEOUL=Object.freeze({latitude:37.5326,longitude:126.99});
export const FATO_PRESETS=Object.freeze({
  shared:{label:'공용 1',fatos:[{id:'F1',role:'both'}]},
  split:{label:'이륙 1, 착륙 1',fatos:[{id:'F1',role:'takeoff'},{id:'F2',role:'landing'}]},
  double:{label:'이륙 2, 착륙 2',fatos:[{id:'F1',role:'takeoff'},{id:'F2',role:'takeoff'},{id:'F3',role:'landing'},{id:'F4',role:'landing'}]},
});
export const clone=network=>JSON.parse(JSON.stringify(network));
export const fatoId=(vertiport,fato)=>`fato:${vertiport}:${fato}`;
export const isFato=id=>String(id).startsWith('fato:');
export const vertiportOf=id=>isFato(id)?String(id).split(':')[1]:null;
const round7=v=>Math.round(v*1e7)/1e7;

export function distanceM(a,b){
  const p1=a.latitude*RAD,p2=b.latitude*RAD,dp=p2-p1,dl=(b.longitude-a.longitude)*RAD;
  const h=Math.sin(dp/2)**2+Math.cos(p1)*Math.cos(p2)*Math.sin(dl/2)**2;
  return 2*EARTH_M*Math.asin(Math.min(1,Math.sqrt(h)));
}
export function bearingDeg(a,b){
  const p1=a.latitude*RAD,p2=b.latitude*RAD,dl=(b.longitude-a.longitude)*RAD;
  return (Math.atan2(Math.sin(dl)*Math.cos(p2),Math.cos(p1)*Math.sin(p2)-Math.sin(p1)*Math.cos(p2)*Math.cos(dl))/RAD+360)%360;
}
export function destination(point,bearing,metres){
  const d=metres/EARTH_M,b=bearing*RAD,p1=point.latitude*RAD,l1=point.longitude*RAD;
  const p2=Math.asin(Math.sin(p1)*Math.cos(d)+Math.cos(p1)*Math.sin(d)*Math.cos(b));
  const l2=l1+Math.atan2(Math.sin(b)*Math.sin(d)*Math.cos(p1),Math.cos(d)-Math.sin(p1)*Math.sin(p2));
  return {latitude:round7(p2/RAD),longitude:round7(l2/RAD)};
}
// A flat map around one point: kilometres east and north of it.
export function projector(origin=SEOUL){
  const kx=111.32*Math.cos(origin.latitude*RAD),ky=110.574;
  return {origin,toXY:p=>[(p.longitude-origin.longitude)*kx,(p.latitude-origin.latitude)*ky],
    toPoint:(x,y)=>({latitude:round7(origin.latitude+y/ky),longitude:round7(origin.longitude+x/kx)})};
}

export function emptyNetwork(name='새 항로망'){return {schema_version:1,name,vertiports:[],nodes:[],links:[]};}
export function nextId(network,kind){
  const [prefix,used,width]={vertiport:['VP',network.vertiports,3],node:['WP',network.nodes,3],link:['RL',network.links,4]}[kind];
  const numbers=used.map(item=>new RegExp(`^${prefix}(\\d+)$`).exec(item.id)).filter(Boolean).map(m=>Number(m[1]));
  return `${prefix}${String(Math.max(0,...numbers)+1).padStart(width,'0')}`;
}
export const findVertiport=(network,id)=>network.vertiports.find(v=>v.id===id)??null;
export const findNode=(network,id)=>network.nodes.find(n=>n.id===id)??null;
export function findItem(network,id){
  const vertiport=findVertiport(network,id);if(vertiport)return {kind:'vertiport',item:vertiport};
  const node=findNode(network,id);if(node)return {kind:node.fix?'fix':'node',item:node};
  const link=network.links.find(l=>l.id===id);return link?{kind:'link',item:link}:null;
}
export function positionOf(network,id){
  if(isFato(id)){const [,port,pad]=id.split(':'),v=findVertiport(network,port);return v?padPosition(v,pad):null;}
  const node=findNode(network,id);return node?{latitude:node.latitude,longitude:node.longitude}:null;
}
// Same east/north metre frame as route_network.fato_endpoints. Older studies
// have no deck and continue using the port location for every FATO.
function padPosition(port,id){
  const centre=port.deck?.fatos?.find(pad=>pad.id===id)?.center_m;
  return centre?pointOnDeck(port,...centre):{latitude:port.latitude,longitude:port.longitude};
}
export function pointOnDeck(port,east,north){
  const metresPerDegree=111320;
  return {latitude:round7(port.latitude+north/metresPerDegree),
    longitude:round7(port.longitude+east/(metresPerDegree*(Math.cos(port.latitude*RAD)||1e-9)))};
}
export function endpointPositions(network){
  const positions=new Map(network.nodes.map(node=>[node.id,node]));
  for(const port of network.vertiports)for(const pad of port.fatos)
    positions.set(fatoId(port.id,pad.id),padPosition(port,pad.id));
  return positions;
}
export const fixOf=(network,vertiport,role)=>network.nodes.find(n=>n.fix?.vertiport===vertiport&&n.fix.role===role)??null;
export function linked(network,a,b){
  return network.links.some(l=>(l.from===a&&l.to===b)||(!isFato(a)&&!isFato(b)&&l.from===b&&l.to===a));
}
function link(network,from,to){
  if(from===to||linked(network,from,to))return null;
  const item={id:nextId(network,'link'),name:'',from,to,segment:isFato(from)?'C':isFato(to)?'G':'F',width_m:isFato(from)||isFato(to)?null:300};
  network.links.push(item);return item.id;
}

// Put a vertiport's departure and arrival points on its bearings and link them
// to the FATOs that can use them. Mutates the network handed in (a fresh clone).
function syncFixes(network,vertiport){
  const place=(role,bearing)=>{
    const at=destination(vertiport,bearing,FIX_DISTANCE_M);let node=fixOf(network,vertiport.id,role);
    if(!node){
      node={id:nextId(network,'node'),name:`${vertiport.name} ${role==='exit'?'출항점':'입항점'}`,...at,altitude_m:304.8,altitude_reference:'agl',
        fix:{vertiport:vertiport.id,role}};
      network.nodes.push(node);
    }else Object.assign(node,at,{name:`${vertiport.name} ${role==='exit'?'출항점':'입항점'}`});
    return node;
  };
  const exit=place('exit',vertiport.departure_deg),entry=place('entry',vertiport.approach_deg);
  const own=new Set(vertiport.fatos.map(f=>fatoId(vertiport.id,f.id)));
  // FATO links of this vertiport are rebuilt from its FATOs' roles.
  network.links=network.links.filter(l=>!((own.has(l.from)&&l.to===exit.id)||(own.has(l.to)&&l.from===entry.id)||
    (vertiportOf(l.from)===vertiport.id&&!own.has(l.from))||(vertiportOf(l.to)===vertiport.id&&!own.has(l.to))));
  for(const fato of vertiport.fatos){
    if(fato.role!=='landing')link(network,fatoId(vertiport.id,fato.id),exit.id);
    if(fato.role!=='takeoff')link(network,entry.id,fatoId(vertiport.id,fato.id));
  }
  // The way past: traffic between two other vertiports goes from this one's arrival
  // point to its departure point without landing, so a chain of vertiports is one network.
  link(network,entry.id,exit.id);
}
export function addVertiport(network,point,{name,preset='shared',stands=4}={}){
  const next=clone(network),id=nextId(next,'vertiport');
  const vertiport={id,name:name??`버티포트 ${next.vertiports.length+1}`,latitude:round7(point.latitude),longitude:round7(point.longitude),
    stands,pattern:'row',fatos:clone(FATO_PRESETS[preset].fatos),approach_deg:180,departure_deg:0};
  next.vertiports.push(vertiport);syncFixes(next,vertiport);
  return {network:next,id};
}
export function updateVertiport(network,id,changes){
  const next=clone(network),vertiport=findVertiport(next,id);if(!vertiport)return network;
  Object.assign(vertiport,changes);
  if(['stands','pattern','fatos'].some(key=>key in changes)){delete vertiport.deck;delete vertiport.deck_kind;}
  if(changes.fatos){
    const roles=new Map(vertiport.fatos.map(f=>[fatoId(id,f.id),f.role]));
    next.links=next.links.filter(l=>(vertiportOf(l.from)!==id||(roles.has(l.from)&&roles.get(l.from)!=='landing'))&&
      (vertiportOf(l.to)!==id||(roles.has(l.to)&&roles.get(l.to)!=='takeoff')));
  }
  if(changes.latitude!==undefined)vertiport.latitude=round7(vertiport.latitude);
  if(changes.longitude!==undefined)vertiport.longitude=round7(vertiport.longitude);
  // A study opened from the stored network has no automatic points; leave its links alone.
  if(fixOf(next,id,'exit')||fixOf(next,id,'entry')||!next.links.some(l=>vertiportOf(l.from)===id||vertiportOf(l.to)===id))syncFixes(next,vertiport);
  return next;
}
export function addWaypoint(network,point,name){
  const next=clone(network),id=nextId(next,'node');
  next.nodes.push({id,name:name??`지점 ${next.nodes.filter(n=>!n.fix).length+1}`,latitude:round7(point.latitude),longitude:round7(point.longitude),
    altitude_m:304.8,altitude_reference:'agl'});
  return {network:next,id};
}
export function moveItem(network,id,point){
  const found=findItem(network,id);if(!found||found.kind==='link'||found.kind==='fix')return network;
  if(found.kind==='vertiport')return updateVertiport(network,id,{latitude:point.latitude,longitude:point.longitude});
  const next=clone(network);Object.assign(findNode(next,id),{latitude:round7(point.latitude),longitude:round7(point.longitude)});return next;
}
export function updateItem(network,id,changes){
  const found=findItem(network,id);if(!found)return network;
  if(found.kind==='vertiport')return updateVertiport(network,id,changes);
  const next=clone(network);Object.assign(findItem(next,id).item,changes);return next;
}
// Join two things the way a designer means it. Returns the ids of the links made.
export function connect(network,a,b){
  const next=clone(network),made=[],ends=id=>{
    const vertiport=findVertiport(next,id);
    if(!vertiport)return findNode(next,id)?{out:id,into:id}:null;
    const outgoing=next.links.find(l=>vertiportOf(l.from)===id),incoming=next.links.find(l=>vertiportOf(l.to)===id);
    if(!outgoing&&!incoming)syncFixes(next,vertiport);
    const out=fixOf(next,id,'exit')?.id??outgoing?.to,into=fixOf(next,id,'entry')?.id??incoming?.from;
    return out&&into?{out,into}:null;
  };
  const first=ends(a),second=ends(b);
  if(!first||!second||a===b)return {network,links:[]};
  for(const [from,to] of [[first.out,second.into],[second.out,first.into]]){const id=link(next,from,to);if(id)made.push(id);}
  return made.length?{network:next,links:made}:{network,links:[]};
}
export function removeItem(network,id){
  const found=findItem(network,id);if(!found||found.kind==='fix')return network;
  const next=clone(network);
  if(found.kind==='link'){
    // A route between two vertiports is two links, one each way: they go together.
    const a=findNode(next,found.item.from)?.fix,b=findNode(next,found.item.to)?.fix,gone=new Set([id]);
    if(a&&b&&a.vertiport!==b.vertiport){
      const back=next.links.find(l=>findNode(next,l.from)?.fix?.vertiport===b.vertiport&&findNode(next,l.to)?.fix?.vertiport===a.vertiport);
      if(back)gone.add(back.id);
    }
    next.links=next.links.filter(l=>!gone.has(l.id));return next;
  }
  const gone=new Set([id]);
  if(found.kind==='vertiport'){
    next.vertiports=next.vertiports.filter(v=>v.id!==id);
    for(const node of next.nodes)if(node.fix?.vertiport===id)gone.add(node.id);
  }
  next.nodes=next.nodes.filter(n=>!gone.has(n.id));
  next.links=next.links.filter(l=>!gone.has(l.from)&&!gone.has(l.to)&&vertiportOf(l.from)!==id&&vertiportOf(l.to)!==id);
  return next;
}
export function boundsOf(network,proj){
  const points=[...network.vertiports,...network.nodes].map(p=>proj.toXY(p));
  if(!points.length)return [-25,-18,25,18];
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  return [Math.min(...xs)-3,Math.min(...ys)-3,Math.max(...xs)+3,Math.max(...ys)+3];
}
function segmentDistance(px,py,a,b){
  const dx=b[0]-a[0],dy=b[1]-a[1],len=dx*dx+dy*dy,t=len?Math.max(0,Math.min(1,((px-a[0])*dx+(py-a[1])*dy)/len)):0;
  return Math.hypot(px-a[0]-t*dx,py-a[1]-t*dy);
}
// What lies under a point on the flat map (km): vertiports, then points, then links.
export function hitTest(network,proj,x,y,reach=.6){
  let best=null;
  const consider=(id,kind,d,limit)=>{if(d<=limit&&(!best||d<best.distance))best={id,kind,distance:d};};
  for(const v of network.vertiports){const [vx,vy]=proj.toXY(v);consider(v.id,'vertiport',Math.hypot(x-vx,y-vy),reach*1.4);}
  if(best)return best;
  for(const n of network.nodes){const [nx,ny]=proj.toXY(n);consider(n.id,n.fix?'fix':'node',Math.hypot(x-nx,y-ny),reach);}
  if(best)return best;
  for(const l of network.links){
    const a=positionOf(network,l.from),b=positionOf(network,l.to);if(!a||!b)continue;
    consider(l.id,'link',segmentDistance(x,y,proj.toXY(a),proj.toXY(b)),reach*.6);
  }
  return best;
}
export function countsOf(network){
  return {vertiports:network.vertiports.length,waypoints:network.nodes.filter(n=>!n.fix).length,
    cruise:network.links.filter(l=>l.segment==='F').length,
    km:Math.round(network.links.filter(l=>l.segment==='F').reduce((sum,l)=>{
      const a=positionOf(network,l.from),b=positionOf(network,l.to);return a&&b?sum+distanceM(a,b)/1000:sum;},0))};
}
// Three vertiports across Seoul, joined in a line: something to look at on first open.
export function starterNetwork(){
  let network=emptyNetwork('수도권 예시');
  const place=(name,latitude,longitude,departure,approach,preset)=>{
    const made=addVertiport(network,{latitude,longitude},{name,preset});
    network=updateVertiport(made.network,made.id,{departure_deg:departure,approach_deg:approach});return made.id;
  };
  const gimpo=place('김포공항',37.5586,126.7906,90,110,'split'),yeouido=place('여의도',37.5250,126.9240,60,240,'split'),
    jamsil=place('잠실',37.5133,127.1000,270,290,'split');
  network=connect(network,gimpo,yeouido).network;network=connect(network,yeouido,jamsil).network;
  return network;
}
