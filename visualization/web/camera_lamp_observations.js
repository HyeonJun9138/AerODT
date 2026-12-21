// The optical extractor is shared by training, scoring and live reconstruction.
const range=Float32Array.from({length:256},(_,i)=>Math.expm1(i*Math.log(129)/255));
const pick=(sorted,f)=>sorted[Math.floor((sorted.length-1)*f)];

export function lampObservations(cam,size,packed,intervals,lens,pose){
  const ox=cam%2*size,oy=Math.floor(cam/2)*size,tag=new Uint8Array(size*size);
  const at=i=>4*((oy+Math.floor(i/size))*2*size+ox+i%size);
  for(let y=0;y<size;y++){
    let k=4*((oy+y)*2*size+ox),i=y*size;
    for(let x=0;x<size;x++,i++,k+=4)if(packed[k]===8&&packed[k+2]>=69)tag[i]=1;
  }
  const queue=new Int32Array(tag.length),found=[];
  for(let seed=0;seed<tag.length;seed++){
    if(!tag[seed])continue;
    queue[0]=seed;tag[seed]=0;let count=1;
    for(let i=0;i<count;i++){
      const p=queue[i],x=p%size,y=Math.floor(p/size);
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        if(x+dx<0||x+dx>=size||y+dy<0||y+dy>=size)continue;
        const q=p+dx+dy*size;if(!tag[q])continue;
        tag[q]=0;queue[count++]=q;
      }
    }
    if(count<5)continue;
    const du=[],lo=[],hi=[],qs=[],rays=[],indices=[],box=[size,size,0,0];
    const stride=Math.max(1,Math.ceil(count/240));
    for(let j=0;j<count;j+=stride){
      const i=queue[j],r=lens.direction(i);if(!r)continue;
      const k=at(i),x=i%size,y=Math.floor(i/size);
      du.push(range[packed[k+1]]);lo.push(range[intervals[k]]);hi.push(range[intervals[k+1]]);
      qs.push(packed[k+2]/255);rays.push(r);indices.push(i);
      box[0]=Math.min(box[0],x);box[1]=Math.min(box[1],y);box[2]=Math.max(box[2],x);box[3]=Math.max(box[3],y);
    }
    if(rays.length<5)continue;
    for(const a of [du,lo,hi,qs])a.sort((x,y)=>x-y);
    const dir=[0,1,2].map(k=>pick(rays.map(r=>r[k]).sort((a,b)=>a-b),.5));
    const len=Math.hypot(...dir);if(len<.25)continue;
    const ray=dir.map(v=>v/len),hz=Math.max(.05,Math.hypot(ray[0],ray[2]));
    const lateral=rays.map(r=>(ray[2]*r[0]-ray[0]*r[2])/hz).sort((a,b)=>a-b);
    const up=rays.map(r=>r[1]).sort((a,b)=>a-b);
    const width=pick(lateral,.96)-pick(lateral,.04),height=pick(up,.96)-pick(up,.04);
    const w=1+box[2]-box[0],h=1+box[3]-box[1],med=pick(du,.5);
    const features=[Math.log1p(med),Math.log1p(pick(du,.15)),Math.log1p(pick(du,.85)),Math.log1p(pick(lo,.5)),
      Math.log1p(pick(hi,.5)),pick(qs,.5),pick(qs,.90),Math.log(count),Math.log1p(w),Math.log1p(h),
      count/(w*h),width,height,ray[1],Math.log1p(Math.max(0,pose.height_m)),cam];
    found.push({features,indices,cam,ray,box,origin:lens.origin,width,height,median:med,count});
  }
  return found;
}

function treeValue(tree,features){
  let i=0;
  while(tree[i].length===4){
    const [feature,split,left,right]=tree[i];i=features[feature]<=split?left:right;
  }
  return tree[i][0];
}
const estimate=(forest,x)=>forest.reduce((sum,tree)=>sum+treeValue(tree,x),0)/forest.length;

export function rangeLamps(components,model,height){
  const out=[];
  for(const v of components){
    let fit=model,q=estimate(fit.purity,v.features);
    if(q<fit.threshold){
      fit=model.supplement;
      if(!fit)continue;
      q=estimate(fit.purity,v.features);
      if(q<fit.threshold)continue;
    }
    const r=Math.exp(estimate(fit.log_range,v.features));
    if(!(r>=1&&r<=30))continue;
    const centerHeight=estimate(fit.center_agl,v.features);
    if(fit!==model && model.agreement_m!=null){
      const primaryRange=Math.exp(estimate(model.log_range,v.features));
      const horizontal=(r-primaryRange)*Math.hypot(v.ray[0],v.ray[2]);
      if(Math.hypot(horizontal,centerHeight-estimate(model.center_agl,v.features))>model.agreement_m)continue;
    }
    const p=v.ray.map((b,i)=>v.origin[i]+r*b);
    p[1]=centerHeight-height;
    out.push({cam:v.cam,p,label:8,range:r,area:v.count,q,box:v.box,positionKind:'lamp_optical',reliable:true,surfaceIds:[],
      measurement:{center:p,dimensions:{length:v.width*r,height:estimate(fit.visible_height,v.features),width:0},kind:'lamp',signed:false,axisKnown:false,yaw:0}});
  }
  return out;
}

