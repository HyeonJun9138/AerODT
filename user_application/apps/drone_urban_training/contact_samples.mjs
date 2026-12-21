// Run exactly the browser's ground-contact geometry against a frozen optical
// inference. The final three channels of each offline pixel belong to scoring only.
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {inflateSync} from 'node:zlib';
import {groundContactCandidates} from '../../../digital_twin/visualization/web/camera_ground_contact.js';
import {levelPoint,opticalRay} from '../../../digital_twin/visualization/web/fisheye_spatial.js';

const folder=process.argv[2],config=JSON.parse(readFileSync(join(folder,'index.json'),'utf8'));
const {rig,size}=config,N=size*size;
const cameras=rig.mounts.map(m=>{
  const rays=new Float32Array(N*3).fill(NaN);
  for(let i=0;i<N;i++){
    const ray=opticalRay(m,rig.hfov_deg,(i%size+.5)/size,(Math.floor(i/size)+.5)/size);
    if(ray)rays.set(ray,3*i);
  }
  return rays;
});
const records=[];
for(const row of config.rows){
  if(!/^[a-z0-9_-]+$/.test(row.id))throw Error('Invalid optical exposure identifier');
  const frame=inflateSync(readFileSync(join(folder,row.id+'.z')));
  if(frame.length!==32*N)throw Error('Expected four measured optical lenses');
  const packed=new Uint8Array(16*N),intervals=new Uint8Array(16*N);
  for(let cam=0;cam<4;cam++){
    const ox=cam%2*size,oy=Math.floor(cam/2)*size;
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const k=4*((oy+y)*2*size+ox+x),i=8*(cam*N+y*size+x);
      packed[k]=frame[i];packed[k+1]=frame[i+1];packed[k+2]=frame[i+2];
      intervals[k]=frame[i+4];intervals[k+1]=frame[i+3];
    }
  }
  for(let cam=0;cam<4;cam++){
    const pose=row.pose,rays=cameras[cam];
    const lens={origin:levelPoint(rig.mounts[cam].offset_frd_m,pose),direction:i=>
      Number.isFinite(rays[3*i])?levelPoint(rays.subarray(3*i,3*i+3),pose):null};
    const candidates=groundContactCandidates(size,cam,lens,pose.altitude_m,packed,intervals);
    for(const {pixels,hx,hz,label,nominal,features,height,width,support,checked,q} of candidates){
      const instances=new Map();
      for(const i of pixels){
        const k=8*(cam*N+i);
        if((frame[k+6]&15)===label)instances.set(frame[k+7],1+(instances.get(frame[k+7])??0));
      }
      const [id,hits]=[...instances].sort((a,b)=>b[1]-a[1])[0]??[0,0];
      const observed=[];
      for(const i of pixels){
        const k=8*(cam*N+i),code=frame[k+5]*16+(frame[k+6]>>4);
        if((frame[k+6]&15)!==label||frame[k+7]!==id||!code||code>=4094)continue;
        const ray=lens.direction(i);if(!ray)continue;
        const range=Math.expm1(code*Math.log(129)/4094),inv=1/(hx*ray[0]+hz*ray[2]);
        observed.push([inv,range,Math.expm1(frame[k+1]*Math.log(129)/255)]);
      }
      const samples=observed.filter((_,i)=>i%Math.max(1,Math.ceil(observed.length/64))===0);
      records.push({scene:row.id,block:row.block,cam,label,id,hits,n:pixels.length,nominal,features,height,width,support,checked,q,samples});
    }
  }
}
writeFileSync(join(folder,'contact_samples.json'),JSON.stringify(records));
console.log(config.rows.length+' exposures, '+records.length+' optical candidates');
