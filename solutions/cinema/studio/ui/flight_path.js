// Read a section of the single-flight plan in local deck coordinates. The
// planner supplies the actual taxi turns, stand selection and nose headings.
const DEG=Math.PI/180;
export const turn=(a,b,t)=>a+((b-a+540)%360-180)*t;
export function localPoint(site,[lon,lat]){
  return [(lon-site.longitude)*111320*Math.cos(site.latitude*DEG),(lat-site.latitude)*111320];
}
export function standFor(site,gate){
  const {layout}=site;
  const stand=layout.gates.find(g=>g.id===gate)??layout.gates[0];
  const edge=layout.edges.find(e=>e.from===stand.id||e.to===stand.id);
  const [east,north]=stand.center_m;
  const next=edge&&(edge.from===stand.id?edge.points_m[1]:edge.points_m.at(-2));
  return {east,north,heading:next?Math.atan2(next[0]-east,next[1]-north)/DEG:layout.frame.heading_deg};
}

// Face out from the final, surveyed taxiway into the selected pad.
export function padFor({layout},id){
  const pad=layout.fatos.find(f=>f.id===id)??layout.fatos[0];
  const [east,north]=pad.center_m;
  const edge=layout.edges.find(e=>e.from===pad.id||e.to===pad.id);
  const approach=edge&&(edge.from===pad.id?edge.points_m[1]:edge.points_m.at(-2));
  const heading=approach?Math.atan2(east-approach[0],north-approach[1])/DEG:layout.frame.heading_deg;
  return {east,north,heading};
}

export function segment(leg,site){
  const points=leg.path.map(p=>localPoint(site,p));
  const lengths=[0],headings=leg.ground_motion?.headings_deg;
  for(let i=1;i<points.length;i++){
    const [x,y]=points[i-1],[u,v]=points[i];
    lengths.push(lengths.at(-1)+Math.hypot(u-x,v-y));
  }
  const length=lengths.at(-1);
  const point=metres=>{
    const i=lengths.findIndex(m=>m>=metres);
    if(i<=0)return i===0?points[0]:points.at(-1);
    const t=(metres-lengths[i-1])/(lengths[i]-lengths[i-1]);
    return points[i].map((v,j)=>points[i-1][j]*(1-t)+v*t);
  };
  function at(fraction,lookAhead=5){
    const m=length*fraction;
    const [east,north]=point(m);
    const before=point(m-lookAhead),after=point(m+lookAhead);
    let heading=Math.atan2(after[0]-before[0],after[1]-before[1])/DEG;
    if(headings?.length===points.length){
      // Follow nose direction through reverse taxi, soften very brief turns
      // when a two-minute ground leg is edited down to a few seconds.
      let x=0,y=0;
      const radius=Math.min(lookAhead,length/5,m,length-m);
      for(let j=-8;j<=8;j++){
        const offset=m+radius*j/8;
        const i=lengths.findIndex(l=>l>=offset);
        let angle=headings[i<0?headings.length-1:i];
        if(i>0&&lengths[i]>lengths[i-1]){
          angle=turn(headings[i-1],angle,(offset-lengths[i-1])/(lengths[i]-lengths[i-1]));
        }
        const weight=9-Math.abs(j);
        x+=Math.sin(angle*DEG)*weight;y+=Math.cos(angle*DEG)*weight;
      }
      heading=Math.atan2(x,y)/DEG;
    }
    return {east,north,heading};
  }
  return {at,length};
}

export function plannedRoute(from,to,plan){
  if(!from||!to||from.id===to.id)throw new Error('서로 다른 출발지와 도착지 선택');
  if(plan?.departure?.vertiport!==from.id||plan?.arrival?.vertiport!==to.id)throw new Error('비행 계획 확인 필요');
  const leg=stage=>plan.legs.find(l=>l.stage===stage);
  const cruise=leg('cruise'),centre=segment(cruise,from).at(.5);
  const mid={id:'cruise',latitude:from.latitude+centre.north/111320,
    longitude:from.longitude+centre.east/(111320*Math.cos(from.latitude*DEG))};
  return {from,to,mid,plan,departure:segment(leg('gate_out'),from),arrival:segment(leg('gate_in'),to),
    climb:segment(leg('climb'),from),cruise:segment(cruise,mid),descent:segment(leg('descent'),to)};
}
