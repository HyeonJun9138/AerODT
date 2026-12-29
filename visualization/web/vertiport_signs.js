// Where the signs of a deck stand: arithmetic on the layout alone, for the deck's kit (vertiport_deck_kit.js), the close
// paint (vertiport_pilot_detail.js) and the worker that puts meshes together ahead of their use.
import {rotateLayout} from './vertiport_paint.js';
import {rotatePoint, rotationOf, boundsOf, cornerRadius, roundedOutline} from './vertiport_shell.js';

const segmentDistance=(p,a,b)=>{const x=b[0]-a[0],y=b[1]-a[1],n=x*x+y*y,t=n?Math.max(0,Math.min(1,((p[0]-a[0])*x+(p[1]-a[1])*y)/n)):0;return Math.hypot(p[0]-a[0]-t*x,p[1]-a[1]-t*y);};
function inside(p,ring){let yes=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const a=ring[i],b=ring[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])yes=!yes;}return yes;}

// Signs occupy only verified free strips outside every operational circle and lane.
// Dense custom layouts may have no free strip: omit the physical sign in that case.
// Asked once for a layout by its deck kit and once by the close-up paint.
const placedSigns=new WeakMap();
// Worked out in the worker with the deck they stand on (vertiport_mesh_ahead.js): the page need not do it again.
export const keepSigns=(layout,signs)=>{if(!placedSigns.has(layout))placedSigns.set(layout,signs);};
// While the worker is at it (`out` says so), nobody works them out a second time in the page: up to half a second at a large port.
const awaited=new WeakMap();
export const awaitSigns=(layout,out)=>{awaited.set(layout,out);};
export const signsAwaited=layout=>!placedSigns.has(layout)&&Boolean(awaited.get(layout)?.());
export function signsOf(layout){
 if(!placedSigns.has(layout))placedSigns.set(layout,pilotSigns(layout));
 return placedSigns.get(layout);
}
export function pilotSigns(layout){
 const l=rotateLayout(layout,0),corners=l.platform?.corners_m??[],placed=[];
 if(corners.length<3)return placed;
 const bounds=boundsOf(corners),ring=l.platform?.outline_m?.length>=3?l.platform.outline_m:roundedOutline(corners,cornerRadius(bounds.max[0]-bounds.min[0],bounds.max[1]-bounds.min[1],l.platform?.corner_radius_m));
 const zones=[...(l.fatos??[]).map(f=>({...f,kind:'FATO',clearance:f.safety_radius_m??f.radius_m})),...(l.gates??[]).map(g=>({...g,kind:'GATE',clearance:g.radius_m}))];
 const obstacles=[...(l.chargers??[]),...(l.boarding_points??[])];
 for(const zone of zones){
  const radius=.95;
  const access=(l.edges??[]).find(e=>e.from===zone.id||e.to===zone.id);
  const other=access?.from===zone.id?access.points_m?.[1]:access?.points_m?.at(-2);
  const approach=other?Math.atan2(other[1]-zone.center_m[1],other[0]-zone.center_m[0]):Math.atan2(-zone.center_m[1],-zone.center_m[0]);
  let best=null;
  for(const extra of [1.55,2.5,3.5,5])for(let k=0;k<32;k++){
   const a=k*Math.PI/16,p=[zone.center_m[0]+(zone.clearance+extra)*Math.cos(a),zone.center_m[1]+(zone.clearance+extra)*Math.sin(a)];
   if(zones.some(z=>Math.hypot(p[0]-z.center_m[0],p[1]-z.center_m[1])<z.clearance+radius))continue;
   if(!inside(p,ring)||ring.some((v,i)=>segmentDistance(p,v,ring[(i+1)%ring.length])<radius+.5))continue;
   if((l.edges??[]).some(e=>e.points_m.some((v,i)=>i&&segmentDistance(p,e.points_m[i-1],v)<e.width_m/2+radius+.5)))continue;
   if((l.terminal?.deck_walkways_m??[]).some(path=>path.some((v,i)=>i&&segmentDistance(p,path[i-1],v)<radius+1.5)))continue;
   if(obstacles.some(b=>{
    const wall=b.lounge?.corners_m;
    if(wall?.length>=3)return inside(p,wall)||wall.some((v,i)=>segmentDistance(p,v,wall[(i+1)%wall.length])<radius+.5);
    const side=l.dimensions?.charger_size_m??3;
    return Math.hypot(p[0]-b.center_m[0],p[1]-b.center_m[1])<Math.hypot(...(b.size_m??[side,side]))/2+radius+.5;
   }))continue;
   if(placed.some(s=>Math.hypot(p[0]-s.design[0],p[1]-s.design[1])<radius*2+.5))continue;
   // The side of the access lane is legible to an arriving pilot; neither a
   // random compass bearing nor a nearby unrelated stand is an anchor.
   const delta=Math.atan2(Math.sin(a-approach),Math.cos(a-approach));
   const side=Math.abs(Math.abs(delta)-Math.PI/2);
   const score=side*8+extra*2+Math.hypot(...p)*.001;
   if(!best||score<best.score)best={p,score};
  }
  if(best){const toward=[zone.center_m[0]-best.p[0],zone.center_m[1]-best.p[1]],n=Math.hypot(...toward)||1;
   placed.push({id:String(zone.id??zone.marking),kind:zone.kind,role:zone.role,design:best.p,
    center:rotatePoint(best.p,rotationOf(Number(layout.frame?.heading_deg)||0)),
    normal:rotatePoint(toward.map(v=>v/n),rotationOf(Number(layout.frame?.heading_deg)||0)),radius});}
 }
 return placed;
}
