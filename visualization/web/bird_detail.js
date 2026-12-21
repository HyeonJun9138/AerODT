// Candidate locations are proposed on a reduced image. Texture and shape statistics use native sensor pixels.
export class BirdDetailSampler {
  constructor(){
    const canvas=()=>typeof document==='undefined'?new OffscreenCanvas(1,1):document.createElement('canvas');
    this.small=canvas();this.small.width=this.small.height=384;
    this.work=this.small.getContext('2d',{willReadFrequently:true});
    this.patch=canvas();this.patch.width=this.patch.height=40;
    this.ctx=this.patch.getContext('2d',{willReadFrequently:true});
  }
  candidates(source,ox,oy,size,sampling=1){
    const w=384;this.work.drawImage(source,ox,oy,size,size,0,0,w,w);
    const data=this.work.getImageData(0,0,w,w).data;
    const luma=new Uint8Array(w*w);
    for(let i=0;i<luma.length;i++)luma[i]=(data[4*i]+2*data[4*i+1]+data[4*i+2])/4;
    const proposals=[];
    if(sampling===2){
      // Keep local extrema across the lens, including light birds against dark trees.
      // Tile quotas keep sharp buildings in one quadrant from exhausting the patch budget.
      const cells=Array.from({length:64},()=>[]);
      for(let y=10;y<w-10;y+=2)for(let x=10;x<w-10;x+=2){
        if((x-192)**2+(y-192)**2>188**2)continue;
        const k=y*w+x,value=luma[k];
        for(const radius of [2,5,9]){
          const ring=[luma[k-radius],luma[k+radius],luma[k-radius*w],luma[k+radius*w],
            luma[k-radius-radius*w],luma[k+radius+radius*w],luma[k-radius+radius*w],luma[k+radius-radius*w]];
          ring.sort((a,b)=>a-b);
          const contrast=(ring[3]+ring[4])/2-value;
          const score=Math.abs(contrast)-.30*(ring[6]-ring[1]);
          if(score<13)continue;
          const sign=Math.sign(contrast);
          if(sign*(value-luma[k-1])>3||sign*(value-luma[k+w])>3)continue;
          cells[Math.floor(y/48)*8+Math.floor(x/48)].push({x,y,r:radius,score,sign});
          break;
        }
      }
      for(const cell of cells){
        cell.sort((a,b)=>b.score-a.score);
        const kept=[];
        for(const p of cell){
          if(kept.some(q=>(q.x-p.x)**2+(q.y-p.y)**2<Math.max(4,p.r+q.r)**2))continue;
          kept.push(p);if(kept.length===5)break;
        }
        proposals.push(...kept);
      }
    }else{
    for(let y=8;y<w-8;y++)for(let x=8;x<w-8;x++){
      if((x-192)**2+(y-192)**2>184**2)continue;
      const k=y*w+x,value=luma[k];if(value>185||value>luma[k+1]+5||value>luma[k+w]+5)continue;
      for(const r of [3,6]){
        const ring=[luma[k-r],luma[k+r],luma[k-r*w],luma[k+r*w],luma[k-r-r*w],luma[k+r+r*w],luma[k+r-r*w],luma[k-r+r*w]];
        ring.sort((a,b)=>a-b);
        if(ring[2]-value<17||ring[6]-ring[1]>34)continue;
        proposals.push({x,y,r,score:ring[3]-value});break;
      }
    }
    }
    proposals.sort((a,b)=>b.score-a.score);
    const selected=[];
    for(const p of proposals){
      if(selected.some(q=>(q.x-p.x)**2+(q.y-p.y)**2<Math.max(4,p.r+q.r)**2))continue;
      selected.push(p);if(selected.length>=(sampling===2?160:70))break;
    }
    return selected.map(p=>{
      const u=(p.x+.5)/w,v=(p.y+.5)/w;
      const side=(p.r*3.6+4)*size/w;
      this.ctx.drawImage(source,ox+u*size-side/2,oy+v*size-side/2,side,side,0,0,40,40);
      const rgb=this.ctx.getImageData(0,0,40,40).data,features=[side,p.score,p.r];
      let total=0,wx=0,wy=0,xx=0,yy=0,xy=0,edgeEnergy=0;
      const bg=[0,0,0];
      for(let i=0;i<40;i++)for(const k of [i,1560+i,40*i,40*i+39])for(let c=0;c<3;c++)bg[c]+=rgb[4*k+c]/160;
      const cells=new Array(25).fill(0),bgL=(bg[0]+2*bg[1]+bg[2])/4;
      for(let j=1;j<39;j++)for(let i=1;i<39;i++){
        const k=4*(j*40+i),l=(rgb[k]+2*rgb[k+1]+rgb[k+2])/4,dark=Math.max(0,(p.sign??1)*(bgL-l));
        cells[Math.floor(j/8)*5+Math.floor(i/8)]+=Math.min(dark,120)/(64*120);
        if(dark>22){total++;wx+=i;wy+=j;xx+=i*i;yy+=j*j;xy+=i*j;}
        edgeEnergy+=Math.abs(rgb[k]-rgb[k+4]);
      }
      const count=Math.max(1,total),mx=wx/count,my=wy/count;
      features.push(...bg.map(v=>v/255),total/1600,mx/40,my/40,(xx/count-mx*mx)/400,(yy/count-my*my)/400,(xy/count-mx*my)/400,edgeEnergy/36000,...cells);
      if(sampling===2)features.push(p.sign);
      return {u,v,side,features};
    });
  }
}
function forest(model,x){
  let total=0;
  for(const tree of model){
    let k=0;
    while(tree[k][0]>=0){const [f,v,l,r]=tree[k];k=x[f]<=v?l:r;}
    total+=tree[k][1];
  }
  return total/model.length;
}
export function inferBirdDetail(model,candidate){
  const q=forest(model.classifier,candidate.features);
  if(q<model.threshold)return null;
  return {q,range:Math.exp(forest(model.range,candidate.features)),u:candidate.u,v:candidate.v};
}
