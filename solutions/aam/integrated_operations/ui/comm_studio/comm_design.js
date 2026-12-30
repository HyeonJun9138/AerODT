// The pure part of the coverage page: the box a design is worked out in, the routes that can be chosen, the example the
// page opens with, and what a cell of the result is worth. Nothing here touches the page or the server.
const metres=111320;
const finite=Number.isFinite;
export const inside=([x,y],[w,s,e,n])=>x>=w&&x<=e&&y>=s&&y<=n;
export const covers=(outer,[w,s,e,n])=>inside([w,s],outer)&&inside([e,n],outer);
const across=lat=>metres*Math.cos(lat*Math.PI/180);
export const spanMetres=([w,s,e,n])=>[(e-w)*across((s+n)/2),(n-s)*metres];
export const metresBetween=(a,b)=>Math.hypot((a[0]-b[0])*across((a[1]+b[1])/2),(a[1]-b[1])*metres);

// The server prepares at most 12 km a side and snaps a box to 1/500 of a degree.
export const MAX_SIDE_M=11500;
// The example: two stations by the river at 여의도, where nearly every roof has a height.
export const START=Object.freeze({bounds:[126.90,37.51,126.954,37.548],probe:[126.9268,37.5338],
  sites:[{at:[126.904,37.5385],height_m:40,azimuth_deg:180},{at:[126.9437,37.536],height_m:70,azimuth_deg:315}],altitude_m:300});

export function boxAround(points,{least=4000,pad=900,most=MAX_SIDE_M}={}) {
  if(!points.length)return null;
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  const west=Math.min(...xs),east=Math.max(...xs),south=Math.min(...ys),north=Math.max(...ys),x=(west+east)/2,y=(south+north)/2;
  const wide=(east-west)*across(y),high=(north-south)*metres;
  if(wide>most||high>most)return null;
  const half=side=>Math.min(most,Math.max(least,side+2*pad))/2;
  const dx=half(wide)/across(y),dy=half(high)/metres;
  return [x-dx,y-dy,x+dx,y+dy];
}
export function boxAt([x,y],wide,high=wide,{least=1500,most=MAX_SIDE_M}={}) {
  const half=side=>Math.min(most,Math.max(least,side))/2,dx=half(wide)/across(y),dy=half(high)/metres;
  return [x-dx,y-dy,x+dx,y+dy];
}

// How far a cell is above what the receiver needs, dB. Below zero the link is cut; a cell nobody can judge has none.
export function linkMargin(cell,settings) {
  if(!cell||typeof cell.covered!=='boolean')return null;
  const spare=[];
  if(finite(cell.rx_dbm)&&finite(settings.sensitivity_dbm))spare.push(cell.rx_dbm-settings.sensitivity_dbm);
  if(finite(cell.sinr_db)&&finite(settings.min_sinr_db))spare.push(cell.sinr_db-settings.min_sinr_db);
  return spare.length?Math.min(...spare):null;
}

// The designed network as vertiports and the shortest way between two of them.
export function routeBook(network) {
  const at=new Map(),next=new Map(),ports=new Map();
  for(const node of network?.nodes??[])at.set(node.id,[node.longitude,node.latitude]);
  for(const port of network?.vertiports??[]) {
    ports.set(port.id,port.name);at.set('port:'+port.id,[port.longitude,port.latitude]);
  }
  const known=id=>{const [,port]=/^fato:([^:]+):/.exec(id??'')??[];return port&&ports.has(port)?'port:'+port:at.has(id)?id:null;};
  for(const link of network?.links??[]) {
    const from=known(link.from),to=known(link.to);
    if(!from||!to||from===to)continue;
    const far=metresBetween(at.get(from),at.get(to)),join=(a,b)=>{if(!next.has(a))next.set(a,[]);next.get(a).push([b,far]);};
    // Reception is the same both ways: only leaving and reaching a vertiport has a direction.
    join(from,to);if(!from.startsWith('port:')&&!to.startsWith('port:'))join(to,from);
  }
  function path(from,to) {
    const start='port:'+from,goal='port:'+to,far=new Map([[start,0]]),back=new Map(),open=new Set([start]);
    while(open.size) {
      let here=null;for(const id of open)if(here===null||far.get(id)<far.get(here))here=id;
      open.delete(here);
      if(here===goal)break;
      if(here!==start&&here.startsWith('port:'))continue;
      for(const [id,length] of next.get(here)??[]) {
        const total=far.get(here)+length;
        if(total<(far.get(id)??Infinity)){far.set(id,total);back.set(id,here);open.add(id);}
      }
    }
    if(!back.has(goal))return [];
    const ids=[goal];while(ids[0]!==start)ids.unshift(back.get(ids[0]));
    return ids.map(id=>at.get(id));
  }
  return {ports:[...ports].map(([id,name])=>({id,name,at:at.get('port:'+id)})),path,
    // Where the ways out of a vertiport lead at all.
    reaches:(from,to)=>path(from,to).length>1};
}

// The roof at a place: a height, 0 on open ground, null where it is not known, undefined outside the area.
export function roofAt(area,[x,y]) {
  if(!area||!inside([x,y],area.bounds))return undefined;
  const [w,s,e,n]=area.bounds,col=Math.round((x-w)/(e-w)*(area.cols-1)),row=Math.round((n-y)/(n-s)*(area.rows-1));
  return area.building_m[row*area.cols+col]??null;
}
// A station put on a building stands on its roof: inside it, it would reach nothing and blind the whole map.
export const MAST_M=5;
export function onRoof(area,site) {
  const roof=roofAt(area,[site.lon,site.lat]);
  return roof>=site.height_m?{...site,height_m:Math.ceil(roof)+MAST_M}:site;
}

// The longest stretch of a line that lies in the box, its cut ends on the box's edge.
export function clipPath(points,bounds) {
  const parts=[];let part=[];
  for(let i=1;i<points.length;i++) {
    const cut=clipLine(points[i-1],points[i],bounds);
    if(!cut){if(part.length)parts.push(part);part=[];continue;}
    if(!part.length)part.push(cut[0]);
    part.push(cut[1]);
    if(cut[1][0]!==points[i][0]||cut[1][1]!==points[i][1]){parts.push(part);part=[];}
  }
  if(part.length)parts.push(part);
  const length=line=>line.slice(1).reduce((sum,p,i)=>sum+metresBetween(line[i],p),0);
  return parts.sort((a,b)=>length(b)-length(a))[0]??[];
}
function clipLine(a,b,[w,s,e,n]) {
  const [x,y]=a,dx=b[0]-x,dy=b[1]-y;let near=0,far=1;
  for(const [p,q] of [[-dx,x-w],[dx,e-x],[-dy,y-s],[dy,n-y]]) {
    if(p<0)near=Math.max(near,q/p);else if(p>0)far=Math.min(far,q/p);else if(q<0)return null;
  }
  if(near>=far)return null;
  return [near,far].map(t=>t===0?a:t===1?b:[x+t*dx,y+t*dy]);
}
