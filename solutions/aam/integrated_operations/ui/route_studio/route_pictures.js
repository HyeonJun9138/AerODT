// Small pictures of a route network: its map for a list, and the heights along one route.
import {distanceM,findItem,findVertiport,isFato,positionOf} from './network_model.js';

const NS='http://www.w3.org/2000/svg';
const maker=doc=>(tag,attrs={},text)=>{const node=doc.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))if(v!=null)node.setAttribute(k,String(v));if(text!=null)node.textContent=text;return node;};

// Vertiports as dots in their places and the routes between them, north up.
export function networkSketch(doc,network,label){
  const at=new Map([...network.vertiports,...network.nodes].map(p=>[p.id,p]));
  const place=id=>at.get(id)??positionOf(network,id);
  return placesSketch(doc,network.vertiports,label,network.links.filter(l=>l.segment==='F').map(l=>[place(l.from),place(l.to)]).filter(([a,b])=>a&&b));
}
export function placesSketch(doc,ports,label,lines=[]){
  const el=maker(doc),svg=el('svg',{class:'rs-sketch',role:'img','aria-label':label});
  if(!ports.length)return svg;
  const all=[...ports,...lines.flat()],mid=all.reduce((sum,p)=>sum+p.latitude,0)/all.length,k=Math.cos(mid*Math.PI/180),xy=p=>[p.longitude*k,-p.latitude];
  const xs=all.map(p=>xy(p)[0]),ys=all.map(p=>xy(p)[1]),x0=Math.min(...xs),y0=Math.min(...ys),w=Math.max(Math.max(...xs)-x0,.01),h=Math.max(Math.max(...ys)-y0,.01);
  const span=Math.max(w,h*1.5),pad=span*.08;
  svg.setAttribute('viewBox',[x0-pad,y0-pad,w+2*pad,h+2*pad].join(' '));
  for(const [a,b] of lines)svg.append(el('line',{class:'rs-sketch__line',x1:xy(a)[0],y1:xy(a)[1],x2:xy(b)[0],y2:xy(b)[1]}));
  for(const port of ports)svg.append(el('circle',{class:'rs-sketch__port',cx:xy(port)[0],cy:xy(port)[1],r:span*.024}));
  return svg;
}

// The shortest way from a pad to a pad that uses this link: [{id, name, metres, altitude}], or null where the link does not
// lie on one yet. Routes are flown both ways; the paths out of and into a pad one way.
export function pathThrough(network,linkId){
  const link=network.links.find(l=>l.id===linkId);if(!link)return null;
  const out=new Map(),length=l=>{const a=positionOf(network,l.from),b=positionOf(network,l.to);return a&&b?distanceM(a,b):Infinity;};
  const add=(map,a,b,m)=>{if(!map.has(a))map.set(a,[]);map.get(a).push([b,m]);};
  const back=new Map();
  for(const l of network.links){const m=length(l);add(out,l.from,l.to,m);add(back,l.to,l.from,m);if(l.segment==='F'){add(out,l.to,l.from,m);add(back,l.from,l.to,m);}}
  // From `start` along `ways` to the nearest pad, never through one and never through `avoid`.
  const toPad=(start,ways,avoid)=>{
    if(isFato(start))return {path:[start],metres:0};
    const best=new Map([[start,0]]),from=new Map(),open=[[0,start]];
    while(open.length){
      open.sort((a,b)=>a[0]-b[0]);const [metres,here]=open.shift();
      if(metres>best.get(here))continue;
      if(isFato(here)){const path=[here];while(path[0]!==start)path.unshift(from.get(path[0]));return {path,metres};}
      for(const [next,m] of ways.get(here)??[])if(next!==avoid&&metres+m<(best.get(next)??Infinity)){best.set(next,metres+m);from.set(next,here);open.push([metres+m,next]);}
    }
    return null;
  };
  const ways=(link.segment==='F'?[[link.from,link.to],[link.to,link.from]]:[[link.from,link.to]]).map(([a,b])=>({before:toPad(a,back,b),after:toPad(b,out,a)})).filter(w=>w.before&&w.after);
  if(!ways.length)return null;
  const way=ways.sort((a,b)=>a.before.metres+a.after.metres-b.before.metres-b.after.metres)[0],ids=[...way.before.path].reverse().concat(way.after.path);
  let metres=0;
  return ids.map((id,i)=>{
    if(i)metres+=distanceM(positionOf(network,ids[i-1]),positionOf(network,id));
    const pad=isFato(id),item=pad?findVertiport(network,id.split(':')[1]):findItem(network,id)?.item;
    return {id,metres,pad,name:pad?item?.name:item?.fix?(item.fix.role==='exit'?'출항점':'입항점'):item?.name||id,altitude:pad?0:item?.altitude_m??0};
  });
}

// The heights along it: a line from pad to pad; a point under the hand says its name and its height.
export function profileChart(doc,path){
  const el=maker(doc),W=100,H=100,length=path.at(-1).metres||1,top=Math.max(100,...path.map(p=>p.altitude))*1.25;
  const x=p=>p.metres/length*W,y=p=>H-p.altitude/top*H,d=path.map((p,i)=>(i?'L':'M')+x(p).toFixed(2)+' '+y(p).toFixed(2)).join('');
  const box=doc.createElement('figure');box.className='rs-profile';
  const svg=el('svg',{viewBox:`0 0 ${W} ${H}`,preserveAspectRatio:'none','aria-hidden':'true'});
  svg.append(el('path',{class:'rs-profile__under',d:`${d}L${W} ${H}L0 ${H}Z`}),el('path',{class:'rs-profile__line',d}));
  const words=doc.createElement('figcaption'),say=text=>{if(words.textContent!==text)words.textContent=text;};
  const whole=`${path[0].name} – ${path.at(-1).name}, ${(length/1000).toFixed(1)} km, 가장 높은 곳 ${Math.round(Math.max(...path.map(p=>p.altitude)))} m`;
  say(whole);
  const plot=doc.createElement('div');plot.className='rs-profile__plot';plot.append(svg);
  for(const point of path){
    const dot=doc.createElement('span');dot.className='rs-profile__dot';dot.style.setProperty('--x',String(x(point)/W));dot.style.setProperty('--y',String(y(point)/H));
    const text=`${point.name}, ${(point.metres/1000).toFixed(1)} km, ${Math.round(point.altitude)} m`;
    dot.title=text;dot.onpointerenter=()=>say(text);dot.onpointerleave=()=>say(whole);plot.append(dot);
  }
  box.append(words,plot);return box;
}
