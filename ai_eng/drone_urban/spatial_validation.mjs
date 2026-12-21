// Replay exactly the receiver's RGB-only 3D fusion and association on independent held-out exposures.
import {readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {MetricProjection,SpatialTracks,levelPoint} from '../../digital_twin/visualization/web/fisheye_spatial.js';
const inputs=createInterface({input:process.stdin,crlfDelay:Infinity});
let rig,proj,clip,tracker,history,step=0;
const dist=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
const stats=Array.from({length:5},()=>({visible:0,estimated:0,matched:0,duplicates:0,dist:0,vertical:0}));
let reappeared=0,associated=0,sameId=0,frames=0;
for await(const line of inputs){
  const msg=JSON.parse(line);
  if(msg.rig){rig=msg.rig;proj=new MetricProjection(rig,msg.size);continue;}
  if(msg.end)break;
  const {pose,size}=msg;
  if(clip!==msg.clip){clip=msg.clip;tracker=new SpatialTracks();history=new Map();step=0;}step++;frames++;
  const raw=readFileSync(msg.pred), truth=readFileSync(msg.truth);
  const estimated=proj.observe(raw,raw,pose).objects.filter(o=>o.reliable);
  const tracks=tracker.update(estimated,pose).filter(o=>o.age===0);
  const surfaces=new Map(), n=proj.samples;
  for(let camera=0;camera<4;camera++){
    const rays=proj.directions[camera],origin=rig.mounts[camera].offset_frd_m;
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const k=4*((Math.floor(camera/2)*size+y*2)*2*size+(camera%2)*size+x*2);
      const id=truth[k+2],label=truth[k];if(!id||!label)continue;
      const d=Math.expm1(truth[k+1]/255*Math.log(129));if(d>40)continue;
      const off=3*(y*n+x);
      if(!Number.isFinite(rays[off]))continue;
      const frd=origin.map((v,i)=>v+d*rays[off+i]),p=levelPoint(frd,pose);
      if(!surfaces.has(id))surfaces.set(id,{id,label,sum:[0,0,0],count:0});
      const v=surfaces.get(id);p.forEach((n,i)=>v.sum[i]+=n);v.count++;
    }
  }
  const visible=[...surfaces.values()].filter(o=>o.count>=4).map(o=>({...o,p:o.sum.map(s=>s/o.count)}));
  for(const v of visible)stats[v.label].visible++;
  for(const v of tracks)stats[v.label].estimated++;
  const pairs=[];
  for(const [i,o] of tracks.entries())for(const [j,v] of visible.entries())if(o.label===v.label){
    const d=dist(o.p,v.p),gate=Math.max(1.25,Math.min(3.25,.18*Math.hypot(...v.p)));
    if(d<=gate)pairs.push({i,j,d});
  }
  pairs.sort((a,b)=>a.d-b.d);const used=new Set(), matched=new Map();
  for(const {i,j,d} of pairs){
    if(used.has(i)||matched.has(j))continue;
    used.add(i);matched.set(j,tracks[i].id);
    const s=stats[tracks[i].label];s.matched++;s.dist+=d;s.vertical+=Math.abs(tracks[i].p[1]-visible[j].p[1]);
  }
  for(let i=0;i<tracks.length;i++)if(!used.has(i)&&pairs.some(p=>p.i===i&&matched.has(p.j)))stats[tracks[i].label].duplicates++;
  visible.forEach((v,j)=>{
    const prev=history.get(v.id),id=matched.get(j);
    if(prev && prev.step<step-1){reappeared++;if(id&&prev.id){associated++;if(id===prev.id)sameId++;}}
    history.set(v.id,{step,id});
  });
  process.stdout.write('ok\n');
}
const names=['background','person','object','bird','tree'];
const summarize=s=>({visible:s.visible,estimated:s.estimated,matched:s.matched,precision:s.matched/Math.max(1,s.estimated),recall:s.matched/Math.max(1,s.visible),mean_position_error_m:s.matched?s.dist/s.matched:null,mean_height_error_m:s.matched?s.vertical/s.matched:null,duplicate_estimates:s.duplicates});
const total=Object.fromEntries(Object.keys(stats[0]).map(k=>[k,stats.reduce((sum,s)=>sum+s[k],0)]));
process.stdout.write(JSON.stringify({frames,scope:'four synchronized cameras, dense RGB model, live receiver fusion; visible surface centroids up to 40 m',...summarize(total),by_class:Object.fromEntries(names.slice(1).map((n,i)=>[n,summarize(stats[i+1])])),occlusion:{reappearances:reappeared,matched_before_and_after:associated,same_track:sameId}})+'\n');

