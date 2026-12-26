// This worker receives photographed pixels, semantic masks and navigation samples only.
import {joinWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';
// The requests below are answered for the window that opened them.
joinWorkspace();
const side=640, grayCanvas=new OffscreenCanvas(side,side);
const ctx=grayCanvas.getContext('2d',{alpha:false,willReadFrequently:true});
let history=[],busy=false,flank=1,generation=0,controller=null,last=-Infinity,lastRequest=null;

function reset(){
  history=[];last=-Infinity;lastRequest=null;flank=1;generation++;
  controller?.abort();controller=null;busy=false;
}

self.onmessage=async({data})=>{
  if(data.reset){reset();return;}
  const {bitmap,pose,mask,rig}=data;
  if(pose[6]<last||pose[6]-last>3)reset();
  if(pose[6]===last){bitmap.close();return;}
  last=pose[6];
  ctx.drawImage(bitmap,0,0,side,side);bitmap.close();
  const rgba=ctx.getImageData(0,0,side,side).data,gray=new Uint8Array(side*side);
  for(let i=0,k=0;i<gray.length;i++,k+=4)gray[i]=(54*rgba[k]+183*rgba[k+1]+19*rgba[k+2])>>8;
  history=history.filter(f=>last-f.pose[6]<=2.3);
  const current={pose,gray,mask};
  let prior,score=Infinity;
  for(const f of history){
    const d=Math.hypot(pose[0]-f.pose[0],pose[2]-f.pose[2]);
    const cost=Math.abs(d-1.65);
    if(d>=.6&&d<=4.5&&cost<score){score=cost;prior=f;}
  }
  history.push(current);
  if(busy||pose[1]<.9)return;
  if(lastRequest){
    const dt=last-lastRequest[6],distance=Math.hypot(...pose.slice(0,3).map((v,k)=>v-lastRequest[k]));
    const turn=Math.abs((pose[3]-lastRequest[3]+540)%360-180);
    if(dt<.5||(distance<.35&&turn<6&&dt<1.5))return;
  }
  lastRequest=pose;
  prior??=current;
  let witness,closest=Infinity;
  for(const f of history){
    if(f.pose[6]>=prior.pose[6])continue;
    const distance=Math.hypot(pose[0]-f.pose[0],pose[2]-f.pose[2]);
    const gap=Math.hypot(prior.pose[0]-f.pose[0],prior.pose[2]-f.pose[2]);
    if(gap<.7||distance<1||distance>6)continue;
    const cost=Math.abs(gap-1.3);
    if(cost<closest){closest=cost;witness=f;}
  }
  const ticket=generation;
  busy=true;controller=new AbortController();
  const active=controller,timeout=setTimeout(()=>active.abort(),6500);
  try{
    const meta={poses:[prior.pose,pose],rig,flank,witness:witness?.pose};
    flank*=-1;
    const response=await fetch('/api/v1/drone/urban/terrain-stereo',{method:'POST',signal:controller.signal,
      headers:{'Content-Type':'application/vnd.aerodt.stereo-atlas.v1','X-AeroDT-Stereo':JSON.stringify(meta)},
      body:new Blob([prior.gray,gray,prior.mask,mask,...(witness?[witness.gray,witness.mask]:[])])});
    if(response.status===429)return;
    if(!response.ok)throw Error(String(response.status));
    const result=await response.json();
    if(ticket===generation)self.postMessage({...result,time:pose[6],position:[pose[0],-pose[2]]});
  }catch(e){
    if(ticket===generation)self.postMessage({error:e.message,time:pose[6]});
  }finally{
    clearTimeout(timeout);if(ticket===generation){busy=false;controller=null;}
  }
};
