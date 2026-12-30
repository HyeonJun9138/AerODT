// The route network the route studio edits: vertiports, waypoints and links in
// the stored shape (C leaves a FATO, F is a cruise corridor flown both ways, G
// arrives at a FATO; a FATO end is `fato:<vertiport>:<fato>`). Every edit returns
// a new network. What makes drawing quick:
//   - a vertiport placed on the map gets a departure point and an arrival point
//     by itself, already linked to its FATOs (C, G); they turn to the traffic they
//     are joined to, with another two for each direction it comes from, until a
//     bearing is set by hand, and lie as far out as the curves there need;
//   - its points are joined where two others have no route between them, so their
//     traffic passes without landing;
//   - joining two vertiports makes the two cruise links between them in one go;
//     joining a vertiport to a waypoint links both of its points to it.
// The server validates the same shape (model_library/route_design.py).
import {History} from '../vertiport_studio/design_model.js';
export {History};
const {CLIMB_END_M,CORNER_DEG,SHARPEST_TURN_DEG,awayFromLink,drawnLinks,tangentM,turnBetween}=await import(import.meta.url.startsWith('file:')
  ?'../../../../../visualization/web/route_curves.js':'/visualization/route_curves.js');

const EARTH_M=6371008.8,RAD=Math.PI/180;
// From a vertiport to a point where the way turns: the climb, and room for the curve after it.
const roomFor=turnDeg=>Math.ceil((CLIMB_END_M+tangentM(Math.min(Math.max(turnDeg,CORNER_DEG),SHARPEST_TURN_DEG)*RAD))/100)*100;
export const FIX_DISTANCE_M=roomFor(CORNER_DEG);
// The way out of a vertiport lies this far to the right of the way in. One direction takes in places up to this far apart; two
// that lie further apart are passed between over two gentle curves.
const APART_DEG=12,SPREAD_DEG=75;
export const SEOUL=Object.freeze({latitude:37.5326,longitude:126.99});
export const FATO_PRESETS=Object.freeze({
  shared:{label:'공용 1',fatos:[{id:'F1',role:'both'}]},
  split:{label:'이륙 1, 착륙 1',fatos:[{id:'F1',role:'takeoff'},{id:'F2',role:'landing'}]},
  double:{label:'이륙 2, 착륙 2',fatos:[{id:'F1',role:'takeoff'},{id:'F2',role:'takeoff'},{id:'F3',role:'landing'},{id:'F4',role:'landing'}]},
});
export const clone=network=>JSON.parse(JSON.stringify(network));
// Findings of the design criteria. The first id of one is the place to move; `criteria_more` names all the places it counts.
export const isCriterion=item=>String(item.code??'').startsWith('criteria_');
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
const fixesOf=(network,vertiport,role)=>network.nodes.filter(n=>n.fix?.vertiport===vertiport&&n.fix.role===role);
export const fixOf=(network,vertiport,role)=>fixesOf(network,vertiport,role)[0]??null;
export function linked(network,a,b){
  return network.links.some(l=>(l.from===a&&l.to===b)||(!isFato(a)&&!isFato(b)&&l.from===b&&l.to===a));
}
function link(network,from,to){
  if(from===to||linked(network,from,to))return null;
  const item={id:nextId(network,'link'),name:'',from,to,segment:isFato(from)?'C':isFato(to)?'G':'F',width_m:isFato(from)||isFato(to)?null:300};
  network.links.push(item);return item.id;
}

// The departure and arrival points of a vertiport. What follows works on the network handed in, a fresh clone.
const WAYS=Object.freeze([{role:'exit',label:'출항점',bearing:'departure_deg',right:1},{role:'entry',label:'입항점',bearing:'approach_deg',right:-1}]);
const apartDeg=(a,b)=>Math.abs((a-b+540)%360-180);
function newFix(network,vertiport,role,bearing){
  const node={id:nextId(network,'node'),name:'',...destination(vertiport,(bearing+360)%360,FIX_DISTANCE_M),altitude_m:304.8,altitude_reference:'agl',
    fix:{vertiport:vertiport.id,role}};
  network.nodes.push(node);return node;
}
// What lies at an end of a link: a vertiport, also for its pads and points, or a waypoint.
function placesOf(network){
  const at=new Map(network.nodes.map(node=>[node.id,node.fix?.vertiport??node.id]));
  return end=>isFato(end)?vertiportOf(end):at.get(end);
}
// Every two places that a route joins, both ways round.
const joinedPlaces=(network,placeOf)=>new Set(network.links.flatMap(l=>{const a=placeOf(l.from),b=placeOf(l.to);return a===b?[]:[`${a}>${b}`,`${b}>${a}`];}));
// Links a vertiport's points to the FATOs that can use them, and an arrival point to a departure point where traffic passes
// without landing: from one place to another that no route joins to it. So a chain of vertiports is one network.
// `anew` puts right what is linked there, else links are only added: of the ways past those for `place`.
function linkWithin(network,vertiport,{anew=false,place=null,placeOf=placesOf(network),joined=joinedPlaces(network,placeOf)}={}){
  const id=vertiport.id,wanted=[],own=network.links.filter(l=>placeOf(l.from)===id||placeOf(l.to)===id);
  const [exits,entries]=WAYS.map(({role})=>fixesOf(network,id,role).map(node=>({id:node.id,
    places:own.filter(l=>l.from===node.id||l.to===node.id).map(l=>placeOf(l.from===node.id?l.to:l.from)).filter(other=>other!==id)})));
  for(const fato of vertiport.fatos){
    if(fato.role!=='landing')for(const exit of exits)wanted.push([fatoId(id,fato.id),exit.id]);
    if(fato.role!=='takeoff')for(const entry of entries)wanted.push([entry.id,fatoId(id,fato.id)]);
  }
  const passed=(from,to)=>from!==to&&!joined.has(`${from}>${to}`)&&(place===null||from===place||to===place);
  for(const entry of entries)for(const exit of exits)if(entry.places.some(from=>exit.places.some(to=>passed(from,to))))wanted.push([entry.id,exit.id]);
  if(anew){
    const keys=new Set(wanted.map(ends=>ends.join('>'))),left=new Set(own.filter(l=>placeOf(l.from)===placeOf(l.to)&&!keys.has(`${l.from}>${l.to}`)));
    if(left.size)network.links=network.links.filter(l=>!left.has(l));
  }
  const known=new Set(own.map(l=>`${l.from}>${l.to}`));
  for(const [from,to] of wanted)if(!known.has(`${from}>${to}`))link(network,from,to);
}
// The fewest directions that take in all of these bearings by place, none wider than SPREAD_DEG.
function directionsOf(places){
  const sorted=[...places].sort((a,b)=>a[1]-b[1]);let best=null;
  for(let first=0;first<sorted.length;first++){
    const found=[];
    for(let i=0;i<sorted.length;i++){
      const [place,bearing]=sorted[(first+i)%sorted.length],open=found.at(-1),width=open?(bearing-open.from+360)%360:0;
      if(open&&width<=SPREAD_DEG){open.width=width;open.places.add(place);}
      else found.push({from:bearing,width:0,places:new Set([place])});
    }
    const widest=Math.max(...found.map(direction=>direction.width));
    if(!best||found.length<best.found.length||(found.length===best.found.length&&widest<best.widest))best={found,widest};
  }
  return best?.found??[];
}
// Turns a vertiport's points to the traffic they are joined to, a point out and a point in for each direction it comes from.
function arrange(network,vertiport){
  const id=vertiport.id,own=new Map(network.nodes.filter(node=>node.fix?.vertiport===id).map(node=>[node.id,node.fix.role]));
  const joined=network.links.filter(l=>!isFato(l.from)&&!isFato(l.to)&&own.has(l.from)!==own.has(l.to)).map(item=>{
    const end=own.has(item.from)?'from':'to',node=findNode(network,item[end==='from'?'to':'from']);
    return {item,end,role:own.get(item[end]),place:findVertiport(network,node.fix?.vertiport)??node};
  });
  const directions=directionsOf(new Map(joined.map(({place})=>[place.id,bearingDeg(vertiport,place)]))),kept=new Set();
  for(const {role,right} of WAYS){
    const left=fixesOf(network,id,role);
    if(!directions.length){kept.add(left[0]??newFix(network,vertiport,role,right>0?0:180));continue;}
    for(const {from,width,places} of directions){
      const bearing=from+width/2+right*APART_DEG/2,near=node=>apartDeg(bearingDeg(vertiport,node),bearing);
      left.sort((a,b)=>near(a)-near(b));
      const node=left.shift()??newFix(network,vertiport,role,bearing);
      Object.assign(node,destination(vertiport,(bearing+360)%360,FIX_DISTANCE_M));kept.add(node);
      for(const {item,end,role:of,place} of joined)if(of===role&&places.has(place.id))item[end]=node.id;
    }
  }
  const gone=new Set(network.nodes.filter(node=>node.fix?.vertiport===id&&!kept.has(node)).map(node=>node.id));
  network.nodes=network.nodes.filter(node=>!gone.has(node.id));network.links=network.links.filter(l=>!gone.has(l.from)&&!gone.has(l.to));
}
// Every point of a vertiport where it belongs: turned to its traffic until a bearing was set by hand (`aim`; a study read back has
// none), and as far out as the sharpest turn there needs. One that moves turns the ways of the others a little, so until none does.
function settle(network){
  const aimed=network.vertiports.filter(vertiport=>vertiport.aim);
  for(const vertiport of aimed)arrange(network,vertiport);
  if(aimed.length){
    const placeOf=placesOf(network),joined=joinedPlaces(network,placeOf);
    for(const vertiport of aimed)linkWithin(network,vertiport,{anew:true,placeOf,joined});
  }
  const at=new Map(network.nodes.map(node=>[node.id,node])),ends=endpointPositions(network),points=[];
  for(const vertiport of network.vertiports)for(const {role} of WAYS)for(const node of fixesOf(network,vertiport.id,role)){
    const pads=[],others=[];
    for(const l of network.links){
      const end=l.from===node.id?l.to:l.to===node.id?l.from:null;if(!end)continue;
      if(vertiportOf(end)===vertiport.id)pads.push(ends.get(end));else if(!isFato(end)&&at.get(end).fix?.vertiport!==vertiport.id)others.push(at.get(end));
    }
    points.push({vertiport,node,pads,others,bearing:bearingDeg(vertiport,node)});
  }
  for(let pass=0,moved=true;moved&&pass<8;pass++){
    moved=false;
    for(const {vertiport,node,pads,others,bearing} of points){
      let metres=0,wanted=FIX_DISTANCE_M,place=node;
      while(wanted>metres){
        metres=wanted;place=destination(vertiport,bearing,metres);
        wanted=roomFor(Math.max(0,...pads.flatMap(pad=>others.map(other=>turnBetween(bearingDeg(place,pad)*RAD,bearingDeg(place,other)*RAD)/RAD))));
      }
      if(place.latitude!==node.latitude||place.longitude!==node.longitude){Object.assign(node,place);moved=true;}
    }
  }
  for(const vertiport of network.vertiports)for(const {role,label,bearing} of WAYS){
    const fixes=fixesOf(network,vertiport.id,role);if(!fixes.length)continue;
    fixes.forEach((node,i)=>{node.name=`${vertiport.name} ${label}`+(fixes.length>1?` ${i+1}`:'');});
    vertiport[bearing]=Math.round(bearingDeg(vertiport,fixes[0])*10)/10%360;
  }
}
export function addVertiport(network,point,{name,preset='shared',stands=4}={}){
  const next=clone(network),id=nextId(next,'vertiport');
  next.vertiports.push({id,name:name??`버티포트 ${next.vertiports.length+1}`,latitude:round7(point.latitude),longitude:round7(point.longitude),
    stands,pattern:'row',fatos:clone(FATO_PRESETS[preset].fatos),approach_deg:180,departure_deg:0,aim:true});
  settle(next);return {network:next,id};
}
export function updateVertiport(network,id,changes){
  const next=clone(network),vertiport=findVertiport(next,id);if(!vertiport)return network;
  const points=WAYS.flatMap(({role,bearing})=>fixesOf(next,id,role).map((node,i)=>({node,bearing:i||!(bearing in changes)?bearingDeg(vertiport,node):changes[bearing]})));
  Object.assign(vertiport,changes);
  if(WAYS.some(({bearing})=>bearing in changes))delete vertiport.aim;
  if(['stands','pattern','fatos'].some(key=>key in changes)){delete vertiport.deck;delete vertiport.deck_kind;}
  if(changes.fatos){
    const roles=new Map(vertiport.fatos.map(f=>[fatoId(id,f.id),f.role]));
    next.links=next.links.filter(l=>(vertiportOf(l.from)!==id||(roles.has(l.from)&&roles.get(l.from)!=='landing'))&&
      (vertiportOf(l.to)!==id||(roles.has(l.to)&&roles.get(l.to)!=='takeoff')));
  }
  if(changes.latitude!==undefined)vertiport.latitude=round7(vertiport.latitude);
  if(changes.longitude!==undefined)vertiport.longitude=round7(vertiport.longitude);
  // The points keep their bearings. A study opened from the stored network has none; leave its links alone.
  for(const {node,bearing} of points)Object.assign(node,destination(vertiport,bearing,FIX_DISTANCE_M));
  if(points.length&&changes.fatos&&!vertiport.aim)linkWithin(next,vertiport,{place:id});
  settle(next);return next;
}
// Turns one point of a vertiport by hand. The others stay where they are from then on.
export function turnFix(network,id,bearing){
  const next=clone(network),node=findNode(next,id),vertiport=node?.fix&&findVertiport(next,node.fix.vertiport);if(!vertiport)return network;
  delete vertiport.aim;Object.assign(node,destination(vertiport,bearing,FIX_DISTANCE_M));
  settle(next);return next;
}
export function addWaypoint(network,point,name){
  const next=clone(network),id=nextId(next,'node');
  next.nodes.push({id,name:name??`경유점 ${next.nodes.filter(n=>!n.fix).length+1}`,latitude:round7(point.latitude),longitude:round7(point.longitude),
    altitude_m:304.8,altitude_reference:'agl'});
  return {network:next,id};
}
export function moveItem(network,id,point){
  const found=findItem(network,id);if(!found||found.kind==='link'||found.kind==='fix')return network;
  if(found.kind==='vertiport')return updateVertiport(network,id,{latitude:point.latitude,longitude:point.longitude});
  const next=clone(network);Object.assign(findNode(next,id),{latitude:round7(point.latitude),longitude:round7(point.longitude)});
  settle(next);return next;
}
export function updateItem(network,id,changes){
  const found=findItem(network,id);if(!found)return network;
  if(found.kind==='vertiport')return updateVertiport(network,id,changes);
  const next=clone(network);Object.assign(findItem(next,id).item,changes);return next;
}
// Join two things the way a designer means it. Returns the ids of the links made.
export function connect(network,a,b){
  const next=clone(network),made=[];
  // Where the links to `other` begin at one of the two, and where the links from it end.
  const ends=(id,other)=>{
    const vertiport=findVertiport(next,id);
    if(!vertiport)return findNode(next,id)?{out:[id],into:[id]}:null;
    const outgoing=next.links.filter(l=>vertiportOf(l.from)===id).map(l=>l.to),incoming=next.links.filter(l=>vertiportOf(l.to)===id).map(l=>l.from);
    if(!outgoing.length&&!incoming.length){vertiport.aim=true;arrange(next,vertiport);}
    const there=findVertiport(next,other)??findNode(next,other),direction=there&&bearingDeg(vertiport,there);
    const [out,into]=WAYS.map(({role,right},i)=>{
      // The point that turns least towards the other. Bearings that were set by hand get another point where none can turn there.
      const fixes=fixesOf(next,id,role),points=fixes.length?fixes:[...new Set([outgoing,incoming][i])].map(end=>findNode(next,end)).filter(Boolean);
      const turn=node=>there?apartDeg(bearingDeg(vertiport,node),direction):0;
      points.sort((a,b)=>turn(a)-turn(b));
      if(fixes.length&&!vertiport.aim&&turn(points[0])>90)points.unshift(newFix(next,vertiport,role,direction+right*APART_DEG/2));
      return points.map(node=>node.id);
    });
    return out.length&&into.length?{out,into}:null;
  };
  if(a===b)return {network,links:[]};
  const first=ends(a,b),second=ends(b,a);
  if(!first||!second)return {network,links:[]};
  for(const [from,to] of [[first.out,second.into],[second.out,first.into]]){
    if(from.some(one=>to.some(other=>linked(next,one,other))))continue;
    const id=link(next,from[0],to[0]);if(id)made.push(id);
  }
  if(!made.length)return {network,links:[]};
  for(const [id,place] of [[a,b],[b,a]]){const vertiport=findVertiport(next,id);if(vertiport&&!vertiport.aim&&fixOf(next,id,'exit'))linkWithin(next,vertiport,{place});}
  settle(next);return {network:next,links:made};
}
export function removeItem(network,id){
  const found=findItem(network,id);if(!found||found.kind==='fix')return network;
  const next=clone(network);
  if(found.kind==='link'){
    // A route between two vertiports is two links, one each way: they go together.
    const a=findNode(next,found.item.from)?.fix,b=findNode(next,found.item.to)?.fix,gone=new Set([id]);
    // What is taken out within a vertiport stays out.
    const within=isFato(found.item.from)?vertiportOf(found.item.from):isFato(found.item.to)?vertiportOf(found.item.to):a&&a.vertiport===b?.vertiport?a.vertiport:null;
    if(within)delete findVertiport(next,within).aim;
    if(a&&b&&a.vertiport!==b.vertiport){
      const back=next.links.find(l=>findNode(next,l.from)?.fix?.vertiport===b.vertiport&&findNode(next,l.to)?.fix?.vertiport===a.vertiport);
      if(back)gone.add(back.id);
    }
    next.links=next.links.filter(l=>!gone.has(l.id));settle(next);return next;
  }
  const gone=new Set([id]);
  if(found.kind==='vertiport'){
    next.vertiports=next.vertiports.filter(v=>v.id!==id);
    for(const node of next.nodes)if(node.fix?.vertiport===id)gone.add(node.id);
  }
  next.nodes=next.nodes.filter(n=>!gone.has(n.id));
  next.links=next.links.filter(l=>!gone.has(l.from)&&!gone.has(l.to)&&vertiportOf(l.from)!==id&&vertiportOf(l.to)!==id);
  settle(next);return next;
}
// Networks that lie far apart (서울권 and 울산권) are looked at one by one: the vertiports that stand within `reach_m` of one
// another, the largest group first, each with the points near it. One group: nothing to choose from.
const AREAS=[['서울권',37.55,127],['울산권',35.55,129.3]];
export function partsOf(network,reach_m=60000){
  const left=new Set(network.vertiports),parts=[];
  while(left.size){
    const [first]=left,group=[first];left.delete(first);
    for(const port of group)for(const other of left)if(distanceM(port,other)<reach_m){group.push(other);left.delete(other);}
    parts.push(group);
  }
  return parts.sort((a,b)=>b.length-a.length).map(vertiports=>({
    name:AREAS.find(([,latitude,longitude])=>distanceM({latitude,longitude},vertiports[0])<reach_m)?.[0]??`${vertiports[0].name??vertiports[0].id} 일대`,
    vertiports,nodes:network.nodes.filter(node=>vertiports.some(port=>distanceM(port,node)<reach_m/2))}));
}
export function boundsOf(network,proj){
  const points=[...network.vertiports,...network.nodes].map(p=>proj.toXY(p));
  if(!points.length)return [-25,-18,25,18];
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  return [Math.min(...xs)-3,Math.min(...ys)-3,Math.max(...xs)+3,Math.max(...ys)+3];
}
// How every link is drawn, by its id: along the curves that are flown where it meets others. In metres on the flat map.
const drawings=new WeakMap();
export function shapesOf(network,proj,ways=null){
  const known=drawings.get(network);if(known?.proj===proj&&known.ways===ways)return known.shapes;
  const positions=endpointPositions(network);
  const shapes=drawnLinks(network.links,id=>positions.has(id)?proj.toXY(positions.get(id)).map(km=>km*1000):null,ways);
  drawings.set(network,{proj,ways,shapes});return shapes;
}
// What lies under a point on the flat map (km): vertiports, then points, then links.
export function hitTest(network,proj,x,y,reach=.6,ways=null){
  let best=null;
  const consider=(id,kind,d,limit)=>{if(d<=limit&&(!best||d<best.distance))best={id,kind,distance:d};};
  for(const v of network.vertiports){const [vx,vy]=proj.toXY(v);consider(v.id,'vertiport',Math.hypot(x-vx,y-vy),reach*1.4);}
  if(best)return best;
  for(const n of network.nodes){const [nx,ny]=proj.toXY(n);consider(n.id,n.fix?'fix':'node',Math.hypot(x-nx,y-ny),reach);}
  if(best)return best;
  for(const [id,shape] of shapesOf(network,proj,ways))consider(id,'link',awayFromLink(shape,x*1000,y*1000)/1000,reach*.6);
  return best;
}
export function countsOf(network){
  return {vertiports:network.vertiports.length,waypoints:network.nodes.filter(n=>!n.fix).length,
    cruise:network.links.filter(l=>l.segment==='F').length,
    km:Math.round(network.links.filter(l=>l.segment==='F').reduce((sum,l)=>{
      const a=positionOf(network,l.from),b=positionOf(network,l.to);return a&&b?sum+distanceM(a,b)/1000:sum;},0))};
}
// The points of these vertiports turned to their traffic, also where a bearing was set by hand or read back from a stored
// study. The same network when nothing has to move.
export function fitFixes(network,ids){
  const next=clone(network);
  for(const vertiport of next.vertiports)if(ids.has(vertiport.id)&&fixOf(next,vertiport.id,'exit')&&fixOf(next,vertiport.id,'entry'))vertiport.aim=true;
  settle(next);
  return JSON.stringify([next.nodes,next.links])===JSON.stringify([network.nodes,network.links])?network:next;
}
// A study read back: a vertiport whose points lie where they would by themselves goes on turning them to its traffic.
export function knowFixes(network){
  const own=new Set(network.vertiports.filter(v=>fixOf(network,v.id,'exit')&&fixOf(network,v.id,'entry')).map(v=>v.id)),fitted=fitFixes(network,own),next=clone(network);
  for(const vertiport of next.vertiports){
    const same=WAYS.every(({role})=>{
      const [now,then]=[network,fitted].map(n=>fixesOf(n,vertiport.id,role).map(node=>bearingDeg(vertiport,node)));
      return now.length===then.length&&now.every(bearing=>then.some(other=>apartDeg(bearing,other)<.5));
    });
    if(own.has(vertiport.id)&&same)vertiport.aim=true;
  }
  return next;
}
// Three vertiports around Seoul, each joined to both others: something to look at on first open that meets the criteria.
export function starterNetwork(){
  let network=emptyNetwork('수도권 예시');
  const place=(name,latitude,longitude)=>{const made=addVertiport(network,{latitude,longitude},{name,preset:'split'});network=made.network;return made.id;};
  const gimpo=place('김포공항',37.5586,126.7906),suseo=place('수서',37.4870,127.1010),ansan=place('안산',37.3028,126.8660);
  for(const [a,b] of [[gimpo,suseo],[suseo,ansan],[ansan,gimpo]])network=connect(network,a,b).network;
  return network;
}
