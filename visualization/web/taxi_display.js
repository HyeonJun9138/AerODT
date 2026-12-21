// Display geometry only. A taxi route still uses the graph and the same
// two-metre, 24-step quadratic corner trim in ground_motion.py. At a branch
// we draw each possible turn softly; no visual turn grants movement authority.
export const CORNER_TRIM_M = 2;
const round = n => Math.round(n * 1000) / 1000 + 0;
const rounded = p => p.map(round);

export function taxiDisplay(layout) {
  const edges = (layout?.edges ?? []).filter(e => e.points_m?.length >= 2);
  const joins = new Map();
  for (const edge of edges) for (const at of ['from', 'to']) {
    const id = edge[at];
    if (id == null) continue;
    if (!joins.has(id)) joins.set(id, []);
    const p = edge.points_m, node = at === 'from' ? p[0] : p.at(-1);
    const next = at === 'from' ? p[1] : p.at(-2);
    const length = Math.hypot(next[0]-node[0],next[1]-node[1]);
    if (length > .001) joins.get(id).push({edge,at,node,next,length,
      outward:[(next[0]-node[0])/length,(next[1]-node[1])/length]});
  }
  const trim = new Map();
  for (const [id, ends] of joins) if (ends.length > 1) {
    trim.set(id,Math.min(CORNER_TRIM_M,...ends.map(e=>e.length*.24)));
  }
  const endpoint = (end,t) => rounded(end.node.map((v,k)=>v+end.outward[k]*t));
  const lines = edges.map(edge=>{
    const points=edge.points_m.map(p=>[...p]);
    for (const at of ['from','to']) {
      const end=joins.get(edge[at])?.find(e=>e.edge===edge&&e.at===at);
      if (end && trim.has(edge[at])) points[at==='from'?0:points.length-1]=endpoint(end,trim.get(edge[at]));
    }
    return {id:edge.id,width_m:edge.width_m,points_m:points};
  });
  const turns=[];
  for (const [id,ends] of joins) {
    const t=trim.get(id);
    if (!t) continue;
    for (let i=0;i<ends.length;i++) for(let j=i+1;j<ends.length;j++) {
      const a=ends[i],b=ends[j],before=endpoint(a,t),after=endpoint(b,t);
      // A reverse traversal would double back, not taxi through a corner.
      if (a.outward[0]*b.outward[0]+a.outward[1]*b.outward[1]>.9999) continue;
      const points=Array.from({length:25},(_,k)=>{
        const f=k/24,g=1-f;
        return rounded([0,1].map(n=>g*g*before[n]+2*g*f*a.node[n]+f*f*after[n]));
      });
      turns.push({node:id,width_m:Math.min(a.edge.width_m,b.edge.width_m),branch:ends.length>2,points_m:points});
    }
  }
  return {lines,turns};
}
