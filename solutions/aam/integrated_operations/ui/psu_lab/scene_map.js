// The lab's scene: the network as a flat drawing with the day replayed on it,
// used to look at one decision at a time. The flights involved are marked, the
// place is ringed, and time runs a few minutes either side of the moment. Links
// and flights turn along the curves that are flown.
const [{drawnLinks,linkPath},{flownTrack}]=await Promise.all(['route_curves.js','route_geometry.js'].map(file=>import((import.meta.url.startsWith('file:')
  ?'../../../../../visualization/web/':'/visualization/')+file)));

const NS='http://www.w3.org/2000/svg',RAD=Math.PI/180;

export function projectorOf(network){
  const points=[...network.vertiports,...network.nodes];
  const lat0=points.reduce((sum,p)=>sum+p.latitude,0)/Math.max(1,points.length),lon0=points.reduce((sum,p)=>sum+p.longitude,0)/Math.max(1,points.length);
  const kx=111.32*Math.cos(lat0*RAD),ky=110.574;
  return p=>[(p.longitude-lon0)*kx,-(p.latitude-lat0)*ky];
}
// The groups of vertiports that lie apart (Seoul and Ulsan are 300 km from each other): one picture of all of them
// would be two specks. Each vertiport is within `gap` km of another of its group; the largest group first.
export function regionsOf(network,gap=60){
  const project=projectorOf(network),left=network.vertiports.map(item=>({item,at:project(item)})),groups=[];
  while(left.length){
    const group=[left.shift()];
    for(let i=0;i<group.length;i++)for(let j=left.length-1;j>=0;j--)
      if(Math.hypot(group[i].at[0]-left[j].at[0],group[i].at[1]-left[j].at[1])<=gap)group.push(...left.splice(j,1));
    groups.push(group.map(entry=>entry.item));
  }
  return groups.sort((a,b)=>b.length-a.length);
}
// Every link end by id: waypoints, and a FATO at its vertiport.
export function endsOf(network){
  const ends=new Map(network.nodes.map(node=>[node.id,node]));
  for(const vertiport of network.vertiports)for(const fato of vertiport.fatos)ends.set(`fato:${vertiport.id}:${fato.id}`,vertiport);
  return ends;
}
// A flight's way over its places, worked out once. It flies to a place itself where it waits.
const tracks=new WeakMap();
function trackOf(flight,ends){
  let known=tracks.get(flight);
  if(known?.ends!==ends){
    const places=flight.nodes.map(id=>ends.get(id)),stops=flight.nodes.map((_,i)=>i).filter(i=>flight.leave[i]>flight.arrive[i]);
    known={ends,at:places.every(Boolean)?flownTrack(places,stops):null};tracks.set(flight,known);
  }
  return known.at;
}
// Where each flying flight is at one moment: [{id, latitude, longitude, heading, state}].
// state: 'pad' on the take-off FATO, 'flying', 'hold' waiting at a waypoint.
export function positionsAt(flights,ends,t){
  const out=[];
  for(const flight of flights){
    if(flight.lift_off_s===undefined||t<flight.lift_off_s||t>=(flight.pad_release_s??flight.touchdown_s))continue;
    const {nodes,arrive,leave}=flight;
    if(t>=flight.touchdown_s){
      const pad=ends.get(nodes.at(-1));
      if(pad)out.push({id:flight.id,latitude:pad.latitude,longitude:pad.longitude,heading:0,state:'fato_wait'});
      continue;
    }
    for(let i=0;i<nodes.length;i++){
      const here=ends.get(nodes[i]);if(!here)break;
      if(t<leave[i]){out.push({id:flight.id,latitude:here.latitude,longitude:here.longitude,heading:0,state:i===0?'pad':'hold'});break;}
      if(i===nodes.length-1){out.push({id:flight.id,latitude:here.latitude,longitude:here.longitude,heading:0,state:'pad'});break;}
      if(t<arrive[i+1]){
        const at=trackOf(flight,ends)?.(i,(t-leave[i])/Math.max(1e-6,arrive[i+1]-leave[i]));
        if(at)out.push({id:flight.id,...at,state:'flying'});
        break;
      }
    }
  }
  return out;
}
// The place an event names, as a point on the map.
export function placeOf(event,network,ends){
  const {kind,id}=event.place;
  if(kind==='node'||kind==='fato')return ends.get(id)??null;
  if(kind==='vertiport')return network.vertiports.find(v=>v.id===id)??null;
  const link=network.links.find(l=>l.id===id),a=link&&ends.get(link.from),b=link&&ends.get(link.to);
  return a&&b?{latitude:(a.latitude+b.latitude)/2,longitude:(a.longitude+b.longitude)/2}:null;
}

// What the drawing shows keeps one size on screen, in pixels, whatever scale the network is drawn at: a small
// network fills a large window without its marks swelling, and a large one (Seoul to Ulsan) keeps its names legible.
const SIZE=Object.freeze({pad:7,node:3,name:14,gap:4,mark:16,craft:8,picked:11,tag:12});
const HANGUL=/[ᄀ-ᇿ㄰-㆏가-힯]/;

export class SceneMap{
  constructor({document=globalThis.document,host}){
    Object.assign(this,{document,host});
    this.network=null;this.ends=new Map();this.project=null;this.flights=[];this.mark=null;this.focus=new Set();this.t=0;
    this.view=null;this.px=null;this.downward=new Set();
    this.svg=document.createElementNS(NS,'svg');this.svg.setAttribute('class','pl-map');this.svg.setAttribute('role','img');
    this.base=document.createElementNS(NS,'g');this.live=document.createElementNS(NS,'g');this.svg.append(this.base,this.live);
    host.append(this.svg);
    // Laid out again whenever the drawing's place changes size (the window, the sidebar, the timeline opening).
    const Observer=document.defaultView?.ResizeObserver;
    if(Observer){this.observer=new Observer(()=>this.measure());this.observer.observe(this.svg);}
  }
  // Drawing units per screen pixel (the drawing meets its box). Nothing changes while the drawing is out of sight.
  measure(){
    const box=this.svg.getBoundingClientRect?.(),view=this.view;
    if(!view||!box?.width||!box?.height)return;
    const px=Math.max(view.w/box.width,view.h/box.height);
    if(this.px&&Math.abs(px-this.px)<=this.px*.01)return;
    this.px=px;this.layout();this.draw();
  }
  // A length on screen in drawing units; before the drawing has been seen, as if its extent were 640 pixels across.
  size(pixels){return pixels*(this.px??(this.view?.extent??100)/640);}
  el(tag,attrs={},text){
    const node=this.document.createElementNS(NS,tag);
    for(const [name,value] of Object.entries(attrs))if(value!==undefined&&value!==null)node.setAttribute(name,String(value));
    if(text!==undefined)node.textContent=text;
    return node;
  }
  // `within`: the vertiports the picture is fitted to, all of them otherwise.
  setNetwork(network,within=null){
    this.network=network;this.ends=endsOf(network);this.project=projectorOf(network);this.shapes=null;
    const xy=(within??[...network.vertiports,...network.nodes]).map(this.project),xs=xy.map(p=>p[0]),ys=xy.map(p=>p[1]);
    const pad=Math.max(2,(Math.max(...xs)-Math.min(...xs))*.12),box=[Math.min(...xs)-pad,Math.min(...ys)-pad,Math.max(...xs)+pad,Math.max(...ys)+pad];
    this.view={x:box[0],y:box[1],w:box[2]-box[0],h:box[3]-box[1],extent:Math.max(box[2]-box[0],box[3]-box[1])};
    this.svg.setAttribute('viewBox',`${box[0]} ${box[1]} ${box[2]-box[0]} ${box[3]-box[1]}`);
    // The vertiports a link leaves downward: their names stand above them, clear of the link.
    this.downward=new Set();
    for(const link of network.links)for(const [from,to] of [[link.from,link.to],[link.to,link.from]]){
      const here=String(from).startsWith('fato:')?this.ends.get(from):null,there=this.ends.get(to);
      if(!here||!there||here===there)continue;
      const [x1,y1]=this.project(here),[x2,y2]=this.project(there);
      if(y2-y1>Math.abs(x2-x1)*.5)this.downward.add(here);
    }
    this.px=null;this.measure();
    if(this.px===null){this.layout();this.draw();}
  }
  // The network: links, waypoints, the vertiports and their names. A name stands clear of its square, on the side its
  // links leave free (else the other side); one that would cover another name or square is left to its square's
  // tooltip, so a crowded city stays legible.
  layout(){
    if(!this.network)return;
    const el=(t,a,x)=>this.el(t,a,x),s=value=>this.size(value),nodes=[],names=[],placed=[];
    // The drawing is in kilometres with y down, the curves in metres with y up.
    this.shapes??=drawnLinks(this.network.links,id=>{const end=this.ends.get(id);if(!end)return null;const [x,y]=this.project(end);return [x*1000,-y*1000];},
      this.flights.flatMap(flight=>flight.nodes?[flight.nodes]:[]));
    for(const link of this.network.links)if(this.shapes.has(link.id))
      nodes.push(el('path',{class:`pl-link pl-link--${link.segment}`,d:linkPath(this.shapes.get(link.id),([x,y])=>[x/1000,-y/1000],1/1000),'data-id':link.id}));
    for(const node of this.network.nodes){const [x,y]=this.project(node);nodes.push(el('circle',{class:'pl-node',cx:x,cy:y,r:s(SIZE.node)}));}
    const half=s(SIZE.pad),font=s(SIZE.name),gap=s(SIZE.gap);
    const squares=this.network.vertiports.map(vertiport=>{const [x,y]=this.project(vertiport);return [x-half,y-half,x+half,y+half];});
    const meets=(a,b)=>a[0]<b[2]&&b[0]<a[2]&&a[1]<b[3]&&b[1]<a[3];
    this.network.vertiports.forEach((vertiport,index)=>{
      const [x,y]=this.project(vertiport),name=String(vertiport.name??'').trim();
      const square=el('rect',{class:'pl-vertiport',x:x-half,y:y-half,width:2*half,height:2*half,rx:half*.3});
      if(name)square.append(el('title',{},name));
      nodes.push(square);
      if(!name)return;
      const wide=[...name].reduce((sum,c)=>sum+(HANGUL.test(c)?1:.6),0)*font;
      const at=below=>{const top=below?y+half+gap:y-half-gap-font;return [x-wide/2,top,x+wide/2,top+font];};
      const below=(this.downward.has(vertiport)?[false,true]:[true,false]).find(side=>{
        const box=at(side);return !placed.some(other=>meets(box,other))&&!squares.some((other,j)=>j!==index&&meets(box,other));
      });
      if(below===undefined)return;
      const box=at(below);placed.push(box);
      names.push(el('text',{class:'pl-name',x,y:box[3]-font*.12,'font-size':font},name));
    });
    // Names over everything else, so their halo keeps them clear of the lines they cross.
    this.base.replaceChildren(...nodes,...names);
  }
  // `mark` is a {latitude, longitude} to ring; `focus` the flight ids to pick out.
  show({flights=this.flights,mark=this.mark,focus=this.focus,t=this.t}={}){
    const others=flights!==this.flights;
    Object.assign(this,{flights,mark,focus:new Set(focus),t});
    if(others&&this.network){this.shapes=null;this.layout();}   // the curves over a crossing are those of the flights
    this.draw();
  }
  draw(){
    if(!this.project)return;
    const el=(t,a,x)=>this.el(t,a,x),s=value=>this.size(value),nodes=[];
    if(this.mark){const [x,y]=this.project(this.mark);nodes.push(el('circle',{class:'pl-mark',cx:x,cy:y,r:s(SIZE.mark)}));}
    const craft=positionsAt(this.flights,this.ends,this.t);
    for(const item of craft){
      const [x,y]=this.project(item),picked=this.focus.has(item.id);
      nodes.push(el('path',{class:'pl-aircraft','data-state':item.state,'data-picked':picked||undefined,d:'M0 -1L.62 .8L0 .42L-.62 .8Z',
        transform:`translate(${x} ${y}) rotate(${item.heading}) scale(${s(picked?SIZE.picked:SIZE.craft)})`}));
      if(picked)nodes.push(el('text',{class:'pl-tag',x:x+s(10),y:y-s(7),'font-size':s(SIZE.tag)},item.id.replace('FPL','').replace(/^0+/,'')));
    }
    this.count=craft.length;
    this.live.replaceChildren(...nodes);
  }
  destroy(){this.observer?.disconnect();this.svg.remove();}
}
