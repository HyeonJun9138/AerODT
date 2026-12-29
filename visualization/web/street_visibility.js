// The worker receives a direction in the road mesh's east/north frame.
// Filter the local flow before serialization, keeping nearby actors first.
const desktop=[[230,72,100],[146,47,66],[80,27,38]];
const mobile=[[78,26,40],[53,18,28],[32,12,18]];
const reach=[1,.82,.66];

export function trafficKey(actor){return actor.kind+'/'+actor.id;}
export function selectTraffic(actors,eye,view,small,existing){
  const {u,v,down,height,limit,level=0}=view;
  const slots=(small?mobile:desktop)[level],items=[[],[],[]];
  const range=small?[455,210,277]:[845,343,490];
  for(const actor of actors){
    const dx=actor.x-eye.x,dy=actor.y-eye.y;
    const depth=u*dx+v*dy+down*height;
    const length=Math.sqrt(dx*dx+dy*dy+height*height);
    if(depth<limit*length-40)continue;
    const k=actor.kind==='walk'?1:actor.kind==='signal'||actor.kind==='pedSignal'?2:0;
    if(length>range[k]*reach[level])continue;
    actor.cost=length-.28*depth-(existing?.has(trafficKey(actor))?22:0);
    items[k].push(actor);
  }
  const out=[];
  for(let i=0;i<items.length;i++){
    const list=items[i];
    list.sort((a,b)=>a.cost-b.cost);
    for(let j=0;j<Math.min(list.length,slots[i]);j++)out.push(list[j]);
  }
  return out;
}
