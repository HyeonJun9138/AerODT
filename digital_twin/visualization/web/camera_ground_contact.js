// Monocular ground contact for a pedestrian or cyclist. Geometry is expressed
// in the camera's level frame (+Y up). A learned correction accounts for a
// segmented foot or wheel stopping above the ground in the image.
const rangeCode=Float32Array.from({length:256},(_,i)=>Math.expm1(i/255*Math.log(129)));
const quantile=(values,q)=>values[Math.floor(q*(values.length-1))];
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
const around=[[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1]];

// Compare the colours inside one silhouette with neighbouring road observed by the same lens.
// Neither the matte nor the pavement samples change the optical distance fit.
export function pavementOdds(pixels,size,cam,packed,rgb){
  if(pixels.length<32||!rgb)return null;
  const ox=cam%2*size,oy=Math.floor(cam/2)*size;
  const at=i=>4*((oy+Math.floor(i/size))*size*2+ox+i%size);
  const bin=k=>((rgb[k]>>4)<<8)|((rgb[k+1]>>4)<<4)|(rgb[k+2]>>4);
  const inside=new Uint32Array(4096),outside=new Uint32Array(4096),nearby=new Set();
  for(const i of pixels){
    inside[bin(at(i))]++;
    const x=i%size,y=Math.floor(i/size);
    for(const step of [3,6])for(const [dx,dy] of around){
      const u=x+step*dx,v=y+step*dy;
      if(u<0||v<0||u>=size||v>=size)continue;
      const j=v*size+u,k=at(j);
      if((packed[k]===6||packed[k]===10)&&packed[k+2]>=.70*255)nearby.add(j);
    }
  }
  if(nearby.size<18)return null;
  for(const i of nearby)outside[bin(at(i))]++;
  const odds=new Float32Array(4096);
  for(let id=0;id<4096;id++){
    if(!inside[id])continue;
    const r=id>>8,g=(id>>4)&15,b=id&15;
    let fg=0,bg=0;
    for(let dr=-1;dr<=1;dr++)for(let dg=-1;dg<=1;dg++)for(let db=-1;db<=1;db++){
      if(r+dr<0||r+dr>15||g+dg<0||g+dg>15||b+db<0||b+db>15)continue;
      const neighbour=(r+dr)*256+(g+dg)*16+b+db;
      const weight=1/(1+2*Math.abs(dr))/(1+2*Math.abs(dg))/(1+2*Math.abs(db));
      fg+=inside[neighbour]*weight;bg+=outside[neighbour]*weight;
    }
    if(bg>=4)odds[id]=(bg/nearby.size)/(fg/pixels.length+.006);
  }
  return Float32Array.from(pixels,i=>odds[bin(at(i))]);
}

function measure(pixels,label,lens,at,packed,intervals,size,cam,height){
  const {origin,direction}=lens;
  let hx=0,hz=0,confidence=0,edge=0,minX=size,minY=size,maxX=0,maxY=0;
  const observations=[],stride=Math.max(1,Math.ceil(pixels.length/480));
  for(let j=0;j<pixels.length;j+=stride){
    const i=pixels[j],ray=direction(i);if(!ray)continue;
    const x=i%size,y=Math.floor(i/size),k=at(i);
    hx+=ray[0];hz+=ray[2];confidence+=packed[k+2]/255;
    minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
    if(Math.hypot((x+.5)*2/size-1,(y+.5)*2/size-1)>.97)edge++;
    observations.push({i,ray,k});
  }
  const count=observations.length,mag=Math.hypot(hx,hz);
  if(count<10||mag<.13*count||edge>.30*count)return null;
  hx/=mag;hz/=mag;
  const slopes=[],tangents=[],prior=[],spans=[];
  for(const sample of observations){
    const {ray,k}=sample,g=hx*ray[0]+hz*ray[2];if(g<.075)return null;
    sample.g=g;sample.slope=-ray[1]/g;
    slopes.push(sample.slope);tangents.push((hz*ray[0]-hx*ray[2])/g);
    prior.push(rangeCode[packed[k+1]]*g);
    spans.push((rangeCode[intervals[k+1]]-rangeCode[intervals[k]])*g);
  }
  for(const a of [slopes,tangents,prior,spans])a.sort((a,b)=>a-b);
  const floor=height+origin[1],foot=quantile(slopes,.975),head=quantile(slopes,.025);
  if(!(floor>.65&&foot>.055))return null;
  const nominal=floor/foot,H=nominal*(foot-head),W=nominal*(quantile(tangents,.975)-quantile(tangents,.025));
  if(nominal<.45||nominal>28||H<.12||H>4.5||W<.065||W>4.8)return null;
  let probed=0,ground=0,consistent=0;
  const lower=quantile(slopes,.80);
  for(const {i,slope} of observations){
    if(slope<lower)continue;
    const x=i%size,y=Math.floor(i/size);
    let next=null,best=slope;
    for(const [dx,dy] of around){
      const u=x+dx*3,v=y+dy*3;
      if(u<0||u>=size||v<0||v>=size)continue;
      const j=v*size+u,ray=direction(j);if(!ray)continue;
      const g=ray[0]*hx+ray[2]*hz,angle=-ray[1]/g;
      if(g>.07&&angle>best){best=angle;next={k:at(j),ray};}
    }
    if(!next||packed[next.k]===label)continue;
    probed++;
    if(![6,10].includes(packed[next.k])||packed[next.k+2]<.55*255)continue;
    ground++;
    const d=floor/(-next.ray[1]);
    if(d>0&&Math.abs(rangeCode[packed[next.k+1]]-d)<Math.max(.7,.20*d))consistent++;
  }
  const support=ground/Math.max(1,probed),checked=consistent/Math.max(1,probed);
  const mean=confidence/count,fill=clamp(pixels.length/((maxX-minX+1)*(maxY-minY+1)),0,1);
  const features=[Math.log(nominal),Math.log(floor),Math.log(H+.05),Math.log(W+.05),
    Math.log(clamp(quantile(prior,.5)/nominal,.2,5)),clamp(quantile(spans,.5)/nominal,0,3),
    mean,fill,Math.log1p(pixels.length),support,checked,edge/count,quantile(slopes,.5),
    clamp((quantile(slopes,.5)-head)/Math.max(.01,foot-head),0,1)];
  return {label,cam,pixels,hx,hz,nominal,height:H,width:W,q:mean,support,checked,features};
}

export function groundContactCandidates(size,cam,lens,height,packed,intervals){
  if(!(height>.65&&height<26)||!intervals)return [];
  const ox=cam%2*size,oy=Math.floor(cam/2)*size,limit=size*size;
  const at=i=>4*((oy+Math.floor(i/size))*size*2+ox+i%size);
  const map=new Uint8Array(limit);
  let left=size,right=-1,top=size,bottom=-1;
  for(let y=0;y<size;y++)for(let x=0,k=4*((oy+y)*2*size+ox);x<size;x++,k+=4){
    const label=packed[k];
    if((label!==1&&label!==9)||packed[k+2]<.6*255)continue;
    map[y*size+x]=label;left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
  }
  if(right<left)return [];
  const queue=new Int32Array((right-left+1)*(bottom-top+1)),out=[];
  for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){
    const i=y*size+x,label=map[i];if(!label)continue;
    let n=1,head=0;queue[0]=i;map[i]=0;
    while(head<n){
      const old=queue[head++],u=old%size,v=Math.floor(old/size);
      for(const [dx,dy] of around){
        const xx=u+dx,yy=v+dy;if(xx<left||xx>right||yy<top||yy>bottom)continue;
        const j=yy*size+xx;if(map[j]!==label)continue;
        queue[n++]=j;map[j]=0;
      }
    }
    if(n<12)continue;
    const result=measure(queue.slice(0,n),label,lens,at,packed,intervals,size,cam,height);
    if(result)out.push(result);
  }
  return out;
}

export function groundContactRange(candidate,weights){
  if(!weights||candidate.nominal>14)return null;
  const f=candidate.features.map((x,i)=>clamp((x-weights.center[i])/weights.scale[i],-4,4));
  const linear=(row,b,input)=>row.reduce((v,w,i)=>v+w*input[i],b);
  const hidden=weights.hidden.map((row,j)=>Math.tanh(linear(row,weights.hidden_bias[j],f)));
  const [flag,shift]=weights.output.map((row,j)=>linear(row,weights.output_bias[j],hidden));
  const probability=1/(1+Math.exp(-flag));
  const distance=candidate.nominal*Math.exp(weights.fraction*.62*Math.tanh(shift));
  return probability>=weights.threshold&&distance<=14?{distance,probability,factor:weights.interval_factor}:null;
}

export function locateGroundContacts(size,cam,lens,height,packed,intervals,model){
  const found=[];
  for(const c of groundContactCandidates(size,cam,lens,height,packed,intervals)){
    const fit=groundContactRange(c,model.classes[c.label]);if(!fit)continue;
    const scale=i=>{const ray=lens.direction(i);return ray?1/(ray[0]*c.hx+ray[2]*c.hz):0;};
    const sample=c.pixels[Math.floor(c.pixels.length/2)],range=fit.distance*scale(sample);
    if(!(range>.4&&range<=22))continue;
    const center=[0,0,0],ranges=new Float32Array(c.pixels.length);
    for(let j=0;j<c.pixels.length;j++){
      const i=c.pixels[j],d=fit.distance*scale(i);
      if(!(d>.4&&d<=25))continue;
      ranges[j]=d;
      const p=lens.point(i,d);
      for(let k=0;k<3;k++)center[k]+=p[k];
    }
    const used=ranges.reduce((v,d)=>v+Number(d>0),0);
    if(used<.95*c.pixels.length)continue;
    for(let k=0;k<3;k++)center[k]/=used;
    found.push({...c,...fit,ranges,center,range,lens,views:1,
      interval_m:[Math.max(0,range-fit.factor*(.35+.1*range)),range+fit.factor*(.35+.1*range)]});
  }
  return found;
}

function sameContact(a,b,size){
  if(a.cam===b.cam||a.label!==b.label)return false;
  const error=Math.hypot(...a.center.map((v,k)=>v-b.center[k]));
  if(error>Math.min(1.7,.45+.09*Math.min(a.range,b.range)))return false;
  function sees(source,point){
    const uv=source.lens.pixel(point);if(!uv)return false;
    const x=Math.round(uv[0]),y=Math.round(uv[1]);
    // Both centres must fall on the other's visible silhouette, allowing three model pixels at an edge.
    return source.pixels.some(i=>Math.abs(i%size-x)<=3&&Math.abs(Math.floor(i/size)-y)<=3);
  }
  return sees(a,b.center)&&sees(b,a.center);
}

// Existing optical-depth triangles have priority. The inferred upright plane
// lasts exactly one exposure and is kept separate from the observed static map.
export function groundContactFrames(candidates,measured,objectFrames,size,packed,rgb){
  const frames=[],proposals=[],properties=new Map(),n=size*size;
  const known=new Set(measured.regions.map(r=>r.id));
  const masks=objectFrames.map(f=>{
    if(!f)return null;
    const mask=new Uint8Array(n);
    for(const part of f.components)if(known.has(part.id)&&(part.label===1||part.label===9))
      for(const i of part.pixels)mask[i]=part.label;
    return mask;
  });
  const selected=[];
  for(const c of candidates.sort((a,b)=>b.probability*Math.sqrt(b.pixels.length)-a.probability*Math.sqrt(a.pixels.length))){
    const covered=masks[c.cam];
    if(covered&&c.pixels.reduce((total,i)=>total+Number(covered[i]===c.label),0)>.25*c.pixels.length)continue;
    const other=selected.find(o=>sameContact(c,o,size));
    if(other){other.views++;continue;}
    selected.push(c);
  }
  for(const c of selected){
    const f=frames[c.cam]??={...c.lens,contact:true,components:[],
      ranges:new Float32Array(n),conf:new Float32Array(n),widths:new Float32Array(n)};
    const id=4*n+c.cam*n+f.components.length;
    const px=[];
    // Held-out validation retained at least 97% of correctly selected human pixels
    // in both the ordinary and close-up capture sets at this likelihood ratio.
    const odds=c.label===1?pavementOdds(c.pixels,size,c.cam,packed,rgb):null;
    const similar=odds?.reduce((s,v)=>s+Number(v>=2.5),0)??0;
    const trim=similar>0&&similar<=.57*c.pixels.length;
    for(let j=0;j<c.pixels.length;j++){
      const i=c.pixels[j],d=c.ranges[j];
      if(!d||masks[c.cam]?.[i]===c.label||(trim&&odds[j]>=2.5))continue;
      f.ranges[i]=d;f.conf[i]=c.q;f.widths[i]=2*c.factor*(.35+.1*d);px.push(i);
    }
    if(px.length<10)continue;
    f.components.push({id,label:c.label,pixels:px});
    const bearing=Math.atan2(c.center[0],-c.center[2])*180/Math.PI;
    const contactSamples=[];
    if(c.label===1){
      const stride=Math.max(1,Math.ceil(px.length/24));
      for(let j=0;j<px.length;j+=stride)contactSamples.push(c.lens.point(px[j],f.ranges[px[j]]));
    }
    proposals.push({label:c.label,p:c.center,cam:c.cam,range:c.range,interval_m:c.interval_m,
      q:c.q,reliable:true,area:px.length/4,bearing_deg:bearing,surfaceIds:[id],groundContact:true,contactSamples});
    properties.set(id,{groundContact:true,sources:c.views,interval_m:c.interval_m,confidence:c.probability,
      pavementPixels:trim?similar:0});
  }
  return {frames,proposals,properties};
}
