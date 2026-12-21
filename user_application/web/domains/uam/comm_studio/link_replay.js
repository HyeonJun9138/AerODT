const lightMps = 299792458;
const finite = Number.isFinite;

// Both views place the solver's paths in the same north-first ellipsoid grid.
export function elevation(area,lon,lat) {
  const [w,s,e,n]=area.bounds;
  const x=Math.max(0,Math.min(area.cols-1,(lon-w)/(e-w)*(area.cols-1)));
  const y=Math.max(0,Math.min(area.rows-1,(n-lat)/(n-s)*(area.rows-1)));
  const i=Math.min(area.cols-2,Math.floor(x)),j=Math.min(area.rows-2,Math.floor(y));
  const dx=x-i,dy=y-j,base=j*area.cols+i;
  let height=0;
  for(const [offset,weight] of [[0,(1-dx)*(1-dy)],[1,dx*(1-dy)],[area.cols,(1-dx)*dy],[area.cols+1,dx*dy]]) {
    if(weight<=0)continue;
    const z=area.terrain_m[base+offset];
    if(!finite(z))return null;
    height+=z*weight;
  }
  return height;
}

export function replayPaths(area,sites,settings,probe) {
  const site=sites.find(site=>site.id===probe?.site_id);
  if(!site || !finite(probe.distance_m) || probe.distance_m<=0) return null;
  const ground=[site.lon,site.lat,probe.profile?.[0]?.ray_m];
  const air=[probe.lon,probe.lat,probe.profile?.at(-1)?.ray_m];
  if(![...ground,...air].every(finite))return null;
  const up=settings.service==='adsb';
  const source=up?air:ground, receiver=up?ground:air, length=probe.distance_m;
  const blocked=probe.los===false;
  const profile=probe.profile?.slice(1,-1)||[];
  if(up)profile.reverse();
  const edge=profile.find(p=>finite(p.roof_m)&&p.roof_m>=p.ray_m)?.distance_m??probe.obstacle?.distance_m;
  const stop=blocked?(finite(edge)?Math.max(0, Math.min(length,up?length-edge:edge)):0):length;
  const direct={points:[source,receiver],distances:[0,length],length,stop,blocked,timeNs:length/lightMps*1e9};
  const xScale=111320*Math.cos((area.bounds[1]+area.bounds[3])*Math.PI/360);
  const dist=(a,b)=>Math.hypot((a[0]-b[0])*xScale,(a[1]-b[1])*111320,a[2]-b[2]);
  const reflections=[];
  for(const path of probe.reflection?.paths||[]) {
    if(!path.point?.every(finite) || !finite(path.height_agl_m) || !finite(path.distance_m) || path.distance_m<=0)continue;
    const z=elevation(area,...path.point);
    if(z===null)continue;
    const bounce=[...path.point,z+path.height_agl_m];
    const first=dist(source,bounce), second=dist(bounce,receiver);
    if(first===0 || second===0)continue;
    const total=path.distance_m;
    reflections.push({points:[source,bounce,receiver],distances:[0,total*first/(first+second),total],
      length:total,stop:total,delayNs:path.excess_delay_ns,relativeDb:path.relative_db});
  }
  return {direct,reflections,durationDistance:Math.max(length,...reflections.map(p=>p.length))};
}

export function propagationFrame(path,travel) {
  const end=Math.min(path.stop,Math.max(0,travel));
  const i=Math.max(0,path.distances.findLastIndex(d=>d<end));
  const start=path.points[i], finish=path.points[i+1];
  const fraction=(end-path.distances[i])/(path.distances[i+1]-path.distances[i]);
  const head=fraction===1?finish:start.map((v,j)=>v+(finish[j]-v)*fraction);
  return {head,trail:[...path.points.slice(0,i+1),head]};
}

// One pulse per path. Distance is shown in slow motion with the same time scale for all paths.
export function startReplay(window,document,model,paint,finish) {
  if(!window.requestAnimationFrame || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    finish();return ()=>{};
  }
  let animation, start=null;
  const tick=now=>{
    if(document.hidden){finish();return;}
    start??=now;
    const phase=(now-start)/2300;
    if(phase>=1.2){finish();return;}
    paint(phase*model.durationDistance);
    animation=window.requestAnimationFrame(tick);
  };
  animation=window.requestAnimationFrame(tick);
  return ()=>window.cancelAnimationFrame(animation);
}
