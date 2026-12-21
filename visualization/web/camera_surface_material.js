import {frameAt,toWorld} from './drone_observed_map.js';

// Each chart covers two metres of one static surface in the GNSS frame.
export const chartPixels=64, chartMetres=2;
const pixelsPerMetre=chartPixels/chartMetres, slab=.65, coarse=16, stride=chartPixels/coarse;
const axes=[[1,2],[0,2],[0,1]], directions=[[1,0],[0,1],[1,1],[1,-1]];
const observed=255, inferred=128;

export class CameraTexturePixels {
  constructor(canvas){
    this.width=canvas.width;this.height=canvas.height;
    this.context=canvas.getContext('2d');this.blocks=new Map();
  }
  region(u0,v0,u1,v1){
    const side=256,x=side*Math.floor(u0*this.width/side),y=side*Math.floor(v0*this.height/side);
    const id=x+','+y;
    let region=this.blocks.get(id);
    const right=Math.min(this.width,Math.floor(u1*this.width)+1),bottom=Math.min(this.height,Math.floor(v1*this.height)+1);
    if(!region||x+region.width<right||y+region.height<bottom){
      const pad=Math.ceil(this.width/64);
      const w=Math.min(this.width-x,Math.max(right-x,side+pad)),h=Math.min(this.height-y,Math.max(bottom-y,side+pad));
      const {data}=this.context.getImageData(x,y,w,h);
      region={x,y,width:w,height:h,data};this.blocks.set(id,region);
    }
    return region;
  }
}

// The deployed weights are fitted per material on masked RGB. A proposal needs
// real colours on opposite sides. Predictions never become input neighbours.
function completeMaterialCell(tile,x,y,model){
  const weights=model?.labels?.[tile.label]?.weights;
  if(!weights)return null;
  const scores=[],supports=[];
  let normalizer=0;
  function neighbor(dx,dy,sign){
    for(let distance=1;distance<=model.reach;distance++){
      const i=x+sign*dx*distance,j=y+sign*dy*distance;
      if(i<0||j<0||i>=coarse||j>=coarse)return null;
      const k=4*((j*stride+2)*chartPixels+i*stride+2);
      if(tile.rgba[k+3]===observed)return {distance,k};
    }
    return null;
  }
  for(const [dx,dy] of directions){
    const l=neighbor(dx,dy,-1),r=neighbor(dx,dy,1);
    if(!l||!r)continue;
    const metric=Math.hypot(dx,dy),sum=l.distance+r.distance,imbalance=Math.abs(l.distance-r.distance)/sum;
    const edge=([0,1,2].reduce((v,c)=>v+Math.abs(tile.rgba[l.k+c]-tile.rgba[r.k+c]),0))/765;
    const pair=[l,r].map(n=>({k:n.k,weight:0,base:1/(n.distance*metric)}));
    normalizer+=pair[0].base+pair[1].base;supports.push(...pair);
    for(const [d,endpoint] of [[sum*metric/2,0],[l.distance*metric,1],[r.distance*metric,1]]){
      scores.push(endpoint*weights[0]+edge*4*weights[1]+d/model.reach*weights[2]+imbalance*weights[3]+
        endpoint*edge*4*weights[4]+d*edge*weights[5]+(metric-1)*weights[6]);
    }
    pair[0].fraction=r.distance/sum;pair[1].fraction=l.distance/sum;
  }
  if(!scores.length)return null;
  const max=Math.max(...scores);let total=0;
  for(let i=0;i<supports.length;i+=2){
    const j=3*i/2,linear=Math.exp(scores[j]-max);
    for(let side=0;side<2;side++){
      const n=supports[i+side];
      n.weight=Math.exp(scores[j+1+side]-max)+n.fraction*linear;total+=n.weight;
    }
  }
  for(const n of supports){n.weight/=total;n.base/=normalizer;}
  return supports;
}

const mixtures=[0,.25,.5,.75,1];
function materialQuality(){
  return {samples:0,losses:new Float64Array(mixtures.length),fraction:1};
}

function recordReveal(quality,learned,baseline,actual){
  const change=learned-baseline;
  for(let j=0;j<mixtures.length;j++)quality.losses[j]+=Math.abs(actual-(baseline+mixtures[j]*change));
}

function completeChart(tile,model,fraction,time){
  for(let j=0;j<coarse;j++)for(let i=0;i<coarse;i++){
    const start=(j*chartPixels+i)*stride,ci=j*coarse+i;
    if(tile.counts[ci]===stride*stride)continue;
    const support=completeMaterialCell(tile,i,j,model);
    if(!support)continue;
    for(let y=0;y<stride;y++)for(let x=0;x<stride;x++){
      const k=4*(start+y*chartPixels+x);
      if(tile.rgba[k+3]===observed)continue;
      if(!tile.rgba[k+3]){tile.generated++;tile.predictedAt[k/4]=time;}
      // Transport matching details within each neighbouring photograph patch.
      // At its boundary only the positively observed centre may supply colour.
      const delta=4*((y-2)*chartPixels+x-2),b=3*(k/4);
      for(let c=0;c<3;c++){
        let colour=0,baseline=0;
        for(const n of support){
          const src=tile.rgba[n.k+delta+3]===observed?n.k+delta:n.k;
          colour+=n.weight*tile.rgba[src+c];baseline+=n.base*tile.rgba[src+c];
        }
        tile.learned[b+c]=Math.round(colour);tile.baseline[b+c]=Math.round(baseline);
        tile.rgba[k+c]=Math.round(tile.baseline[b+c]+fraction*(tile.learned[b+c]-tile.baseline[b+c]));
      }
      tile.rgba[k+3]=inferred;
    }
  }
}

function newChart(id,axis,label,i,j){
  return {id,axis,label,i,j,age:-1,observed:0,generated:0,
    rgba:new Uint8Array(4*chartPixels**2),counts:new Uint8Array(coarse**2),
    baseline:new Uint8Array(3*chartPixels**2),learned:new Uint8Array(3*chartPixels**2),predictedAt:new Float32Array(chartPixels**2),
    plane:[0,0,0],samples:0};
}

export function chartCorners(tile){
  const [u,v]=axes[tile.axis];
  return [[0,0],[1,0],[1,1],[0,1]].map(([a,b])=>{
    const p=[0,0,0];p[u]=(tile.i+a)*chartMetres;p[v]=(tile.j+b)*chartMetres;
    const [depth,du,dv]=tile.plane;
    p[tile.axis]=(depth+(a-.5)*chartMetres*du+(b-.5)*chartMetres*dv)/Math.max(1,tile.samples);
    return p;
  });
}

export class CameraSurfaceMaterial {
  constructor(model=null,limit=384){
    this.model=model;this.limit=limit;this.tiles=new Map();this.time=-1;this.frames=0;this.revision=0;
    this.replaced=0;this.absoluteError=0;this.baselineError=0;this.revealTime=0;
    this.quality={5:materialQuality(),6:materialQuality(),10:materialQuality()};
  }
  setModel(model){
    if(this.model===model)return;
    if(this.model){
      this.quality={5:materialQuality(),6:materialQuality(),10:materialQuality()};
      this.replaced=0;this.absoluteError=0;this.baselineError=0;this.revealTime=0;
    }
    this.model=model;
    for(const tile of this.tiles.values()){
      if(tile.generated){
        for(let k=3;k<tile.rgba.length;k+=4)if(tile.rgba[k]===inferred)tile.rgba[k]=0;
        tile.generated=0;
      }
      if(model)completeChart(tile,model,this.quality[tile.label].fraction,this.time);
    }
    this.revision++;
  }
  integrate(photo,pose,source){
    if(pose.navigation_source!=='gnss_imu_compass'||pose.time_s<=this.time||!photo.materialLabels)return false;
    this.time=pose.time_s;this.frames++;this.revision++;
    const frame=frameAt(pose),p=photo.positions,world=new Float64Array(p.length);
    for(let k=0;k<p.length;k+=3)world.set(toWorld(p.subarray(k,k+3),frame),k);
    const vertices=photo.indices,uv=photo.uv,dirty=new Set();
    const victims=[...this.tiles.values()].sort((a,b)=>b.age-a.age);
    for(let t=0;t<photo.materialLabels.length;t++){
      const label=photo.materialLabels[t];
      if(label!==5&&label!==6&&label!==10)continue;
      const quality=this.quality[label];
      const a=vertices[t*3],b=vertices[t*3+1],c=vertices[t*3+2];
      const at=(index,axis)=>world[3*index+axis];
      const ab=[0,1,2].map(k=>at(b,k)-at(a,k)),ac=[0,1,2].map(k=>at(c,k)-at(a,k));
      const normal=[ab[1]*ac[2]-ab[2]*ac[1],ab[2]*ac[0]-ab[0]*ac[2],ab[0]*ac[1]-ab[1]*ac[0]];
      const norm=Math.hypot(...normal);
      const axis=normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs)));
      if(norm<.001||Math.abs(normal[axis])<.65*norm||(label!==5&&axis!==1))continue;
      const [u,v]=axes[axis];
      const au=at(a,u),av=at(a,v),ad=at(a,axis),det=ab[u]*ac[v]-ab[v]*ac[u];
      const lowX=Math.ceil(Math.min(au,at(b,u),at(c,u))*pixelsPerMetre-.5);
      const hiX=Math.floor(Math.max(au,at(b,u),at(c,u))*pixelsPerMetre-.5);
      const lowY=Math.ceil(Math.min(av,at(b,v),at(c,v))*pixelsPerMetre-.5);
      const hiY=Math.floor(Math.max(av,at(b,v),at(c,v))*pixelsPerMetre-.5);
      if(hiX<lowX||hiY<lowY||hiX-lowX>4*chartPixels||hiY-lowY>4*chartPixels)continue;
      const ua=uv[2*a],va=uv[2*a+1],ub=uv[2*b],vb=uv[2*b+1],uc=uv[2*c],vc=uv[2*c+1];
      const rect=source.region(Math.min(ua,ub,uc),Math.min(va,vb,vc),Math.max(ua,ub,uc),Math.max(va,vb,vc));
      const slopeU=-normal[u]/normal[axis],slopeV=-normal[v]/normal[axis];
      for(let j=Math.floor(lowY/chartPixels);j<=Math.floor(hiY/chartPixels);j++){
        for(let i=Math.floor(lowX/chartPixels);i<=Math.floor(hiX/chartPixels);i++){
          const centerDepth=ad+slopeU*((i+.5)*chartMetres-au)+slopeV*((j+.5)*chartMetres-av);
          const layer=Math.round(centerDepth/slab),id=[axis,i,j,layer,label].join(',');
          let tile=this.tiles.get(id),written=0;
          const x0=i*chartPixels,y0=j*chartPixels;
          const xmax=Math.min(hiX,x0+chartPixels-1),ymax=Math.min(hiY,y0+chartPixels-1);
          for(let y=Math.max(lowY,y0);y<=ymax;y++)for(let x=Math.max(lowX,x0);x<=xmax;x++){
            const du=(x+.5)/pixelsPerMetre-au,dv=(y+.5)/pixelsPerMetre-av;
            const s=(du*ac[v]-dv*ac[u])/det,h=(ab[u]*dv-ab[v]*du)/det;
            if(s<0||h<0||s+h>1)continue;
            if(!tile){
              if(this.tiles.size>=this.limit){
                while(victims.length&&victims.at(-1).age===this.frames)victims.pop();
                if(!victims.length)break;
                this.tiles.delete(victims.pop().id);
              }
              tile=newChart(id,axis,label,i,j);this.tiles.set(id,tile);
            }
            tile.age=this.frames;
            const ix=x-x0,iy=y-y0,k=4*(iy*chartPixels+ix);
            const px=Math.floor((ua+s*(ub-ua)+h*(uc-ua))*source.width)-rect.x;
            const py=Math.floor((va+s*(vb-va)+h*(vc-va))*source.height)-rect.y;
            const src=4*(py*rect.width+px),ci=(iy>>2)*coarse+(ix>>2);
            const red=rect.data[src],green=rect.data[src+1],blue=rect.data[src+2];
            if(tile.rgba[k+3]!==observed){
              if(tile.rgba[k+3]===inferred){
                this.replaced++;tile.generated--;
                this.revealTime+=Math.max(0,pose.time_s-tile.predictedAt[k/4]);
                this.absoluteError+=Math.abs(red-tile.rgba[k])+Math.abs(green-tile.rgba[k+1])+Math.abs(blue-tile.rgba[k+2]);
                const n=3*(k/4);this.baselineError+=Math.abs(red-tile.baseline[n])+Math.abs(green-tile.baseline[n+1])+Math.abs(blue-tile.baseline[n+2]);
                quality.samples++;
                recordReveal(quality,tile.learned[n],tile.baseline[n],red);
                recordReveal(quality,tile.learned[n+1],tile.baseline[n+1],green);
                recordReveal(quality,tile.learned[n+2],tile.baseline[n+2],blue);
              }
              tile.counts[ci]++;tile.observed++;
            }
            tile.rgba[k]=red;tile.rgba[k+1]=green;tile.rgba[k+2]=blue;tile.rgba[k+3]=observed;written++;
          }
          if(written){
            tile.plane[0]+=centerDepth*written;tile.plane[1]+=slopeU*written;tile.plane[2]+=slopeV*written;
            tile.samples+=written;dirty.add(tile);
          }
        }
      }
    }
    // Use only earlier, now observed predictions to choose the next mixture.
    // Hold the independently trained weights until this surface has enough returning pixels.
    for(const quality of Object.values(this.quality)){
      if(quality.samples>=256){
        const best=Math.min(...quality.losses);
        const index=quality.losses.lastIndexOf(best);
        quality.fraction=mixtures[index];
      }
    }
    if(this.model)for(const tile of dirty)completeChart(tile,this.model,this.quality[tile.label].fraction,this.time);
    return true;
  }
  stats(){
    let seen=0,generated=0;
    for(const tile of this.tiles.values()){seen+=tile.observed;generated+=tile.generated;}
    return {frames:this.frames,charts:this.tiles.size,observed:seen,generated,replaced:this.replaced,
      mae:this.replaced?this.absoluteError/(3*this.replaced):null,
      baseline:this.replaced?this.baselineError/(3*this.replaced):null,
      learned:this.replaced?Object.values(this.quality).reduce((sum,q)=>sum+q.losses.at(-1),0)/(3*this.replaced):null,
      secondsToReveal:this.replaced?this.revealTime/this.replaced:null,
      materialMix:Object.fromEntries(Object.entries(this.quality).map(([id,q])=>[id,q.fraction]))};
  }
}
