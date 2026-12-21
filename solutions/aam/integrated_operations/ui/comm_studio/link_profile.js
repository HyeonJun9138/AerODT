// Terrain, building roofs and the radio ray use one elevation axis and distance from the ground site.
export function profileGraph(document, samples) {
  const ns = 'http://www.w3.org/2000/svg';
  const el = (tag,attrs,text) => {
    const node=document.createElementNS(ns,tag);
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,String(value));
    if(text != null) node.textContent=text;
    return node;
  };
  if(!samples?.length) return null;
  const heights=samples.flatMap(p=>[p.terrain_m,p.roof_m,p.ray_m]).filter(Number.isFinite);
  const distance=samples.at(-1).distance_m;
  if(!heights.length || !(distance>0)) return null;
  const w=284,h=118,left=35,right=277,top=9,bottom=93;
  const low=Math.floor(Math.min(...heights)/10)*10, high=Math.max(low+10,Math.ceil(Math.max(...heights)/10)*10);
  const x=p=>left+(right-left)*p.distance_m/distance, y=z=>bottom-(bottom-top)*(z-low)/(high-low);
  const svg=el('svg',{class:'cs-profile',viewBox:'0 0 '+w+' '+h,role:'img','aria-label':'지상국에서 항공기까지 지형, 지붕, 전파 경로 단면. 지형 수직 기준 높이 '+low+' ~ '+high+' m, 거리 '+Math.round(distance)+' m'});
  for(const z of [low,(low+high)/2,high]) {
    svg.append(el('line',{x1:left,y1:y(z),x2:right,y2:y(z),class:'cs-profile-grid'}),
      el('text',{x:left-5,y:y(z)+3,'text-anchor':'end'},Math.round(z)+' m'));
  }
  for(const [key,css,fill] of [['roof_m','cs-roof',true],['terrain_m','cs-ground',true],['ray_m','cs-ray',false]]) {
    let group=[];
    const flush=()=>{
      if(!group.length) return;
      const points=group.map(p=>x(p).toFixed(1)+','+y(p[key]).toFixed(1));
      if(fill) points.push(x(group.at(-1))+','+bottom,x(group[0])+','+bottom);
      svg.append(el(fill?'polygon':'polyline',{points:points.join(' '),class:css}));
      group=[];
    };
    for(const p of samples) {if(Number.isFinite(p[key])) group.push(p);else flush();}
    flush();
  }
  const end=distance>=1000?(distance/1000).toFixed(2)+' km':Math.round(distance)+' m';
  svg.append(el('text',{x:left,y:111},'지상국 0 m'),el('text',{x:right,y:111,'text-anchor':'end'},'항공기 '+end));
  return svg;
}
