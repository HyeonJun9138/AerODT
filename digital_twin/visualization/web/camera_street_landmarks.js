import {projectWidePoint} from './camera_wide_traffic.js';
import {wallHides} from './camera_motion_estimate.js';
import {crownBehindWall} from './camera_static_landmarks.js';

// Confirm a catalog position against the exposure. The camera supplies evidence;
// the catalog supplies the stable world position and nominal height after confirmation.
function silhouetteScore(site,project,read,semantic,scale){
  const h=site.height;
  if(site.label===4){
    let green=0,classified=0,samples=0,low=255,high=0;
    const outside=[0,0],flanks=[0,0],inner=[0,0,0];
    for(const fraction of [.4,.55,.7,.85]){
      for(const offset of [-.48,-.2,0,.2,.48]){
        const xy=project(offset*h,fraction*h);
        if(!xy)continue;
        const rgb=read(...xy);
        if(!rgb)continue;
        const [r,g,b]=rgb,leaf=g-r>4&&g-b>9&&g>26;
        if(Math.abs(offset)>.4){const j=Number(offset>0);flanks[j]++;if(leaf)outside[j]++;continue;}
        samples++;if(leaf)green++;
        if(leaf)inner[offset===0?1:offset<0?0:2]++;
        const lum=(r+2*g+b)/4;low=Math.min(low,lum);high=Math.max(high,lum);
        const s=semantic(...xy);
        if(s?.[0]===4&&s[2]>=125)classified++;
      }
    }
    if(samples<9||Math.min(...flanks)<3||high-low<10)return 0;
    const fill=green/samples,contrast=fill-Math.max(...outside.map((v,i)=>v/flanks[i]));
    if(inner[1]<2||Math.min(inner[0],inner[2])<1)return 0;
    return classified/samples>=.42&&contrast>=.10?Math.max(.62,classified/samples):
      fill>=.5&&contrast>=.22?Math.min(1,.48+.35*fill+.3*contrast):0;
  }
  const base=project(0,.3),top=project(0,3.15);
  if(!base||!top)return 0;
  const dx=top[0]-base[0],dy=top[1]-base[1],length=Math.hypot(dx,dy);
  if(length<17)return 0;
  const nx=-dy/length,ny=dx/length,flank=Math.max(2.2,Math.min(8,length*.055));
  const value=(p,offset)=>{
    const rgb=read(p[0]+offset*nx,p[1]+offset*ny);
    return rgb?(rgb[0]+2*rgb[1]+rgb[2])/4:NaN;
  };
  // Compare both flanks with a narrow central post. Parallel control lines reject fences and textured walls.
  const shaft=Array.from({length:12},(_,i)=>project(0,.35+i*.245)).filter(Boolean);
  const line=shift=>{
    let dark=0,light=0,totalDark=0,totalLight=0;
    for(const p of shaft){
      const centre=value(p,shift),l=value(p,shift-flank),r=value(p,shift+flank);
      const d=Math.min(l,r)-centre,b=centre-Math.max(l,r);
      if(d>10){dark++;totalDark+=Math.min(60,d);}
      if(b>10){light++;totalLight+=Math.min(60,b);}
    }
    return Math.max(dark*2+totalDark/20,light*2+totalLight/20);
  };
  const tolerance=Math.min(7*scale,Math.max(2,length*.045)),candidates=[0,-tolerance/2,tolerance/2,-tolerance,tolerance];
  const best=Math.max(...candidates.map(line));
  if(best<25)return 0;
  const control=Math.max(line(-tolerance-2*flank),line(tolerance+2*flank));
  return best-control>8?Math.min(1,best/50):0;
}

export function streetLandmarkEvidence(sites,projector,pose,image,side,packed){
  const result=[];
  if(!sites?.length||!image)return result;
  const w=projector.size,scale=side/w,yaw=pose.heading_deg*Math.PI/180,c=Math.cos(yaw),s=Math.sin(yaw);
  const lenses=[0,1,2,3].map(cam=>projector.lensGeometry(cam,pose));
  for(const site of sites){
    const dx=site.world[0]-pose.east_m,dz=site.world[2]+pose.north_m,range=Math.hypot(dx,dz);
    if(range<1)continue;
    const x=c*dx+s*dz,z=-s*dx+c*dz,y=site.world[1]-pose.height_m;
    const candidates=[];
    for(let cam=0;cam<4;cam++){
      const lens=lenses[cam],uv=lens.pixel([x,y+site.height*.6,z]);
      if(!uv)continue;
      const radius=Math.hypot(uv[0]/w-.5,uv[1]/w-.5);
      if(radius<.47)candidates.push({cam,lens,radius,uv});
    }
    let best=0,bestCam=null;
    const cameras=[],crowns=[];
    for(const {cam,lens,uv} of candidates.sort((a,b)=>a.radius-b.radius).slice(0,2)){
      const project=(offset,height)=>{
        const p=lens.pixel([x+offset*z/range,y+height,z-offset*x/range]);
        return p&&[(p[0]+.5)*scale-.5,(p[1]+.5)*scale-.5];
      };
      const at=(u,v,n)=>4*((Math.floor(cam/2)*n+v)*n*2+(cam%2)*n+u);
      const read=(u,v)=>{
        const a=Math.round(u),b=Math.round(v);
        if(a<0||b<0||a>=side||b>=side)return null;
        const i=at(a,b,side);return image.subarray(i,i+3);
      };
      const semantic=(u,v)=>{
        if(!packed)return null;
        const a=Math.floor((u+.5)/scale),b=Math.floor((v+.5)/scale);
        if(a<0||b<0||a>=w||b>=w)return null;
        const i=at(a,b,w);return packed.subarray(i,i+3);
      };
      const middle=semantic((uv[0]+.5)*scale-.5,(uv[1]+.5)*scale-.5);
      if(middle&&[2,5,11,12].includes(middle[0])&&middle[2]>=192&&
        Math.expm1(middle[1]*Math.log(129)/255)+2.5<range)continue;
      const score=silhouetteScore(site,project,read,semantic,scale);
      if(score){
        cameras.push(cam);
        if(site.label===4){
          const mid=project(0,site.height*.6),edge=project(.22*site.height,site.height*.6);
          if(mid&&edge)crowns.push({cam,mid,radius:Math.hypot(mid[0]-edge[0],mid[1]-edge[1])});
        }
        if(score>best){best=score;bestCam=cam;}
      }
    }
    if(bestCam!==null)result.push({...site,score:best,cameras,crowns,range});
  }
  // A fully hidden second tree has no independent pixels in this lens.
  const occupied=[],unique=[];
  for(const hit of result.sort((a,b)=>a.range-b.range)){
    if(hit.label===4){
      const visible=hit.crowns.filter(p=>!occupied.some(q=>p.cam===q.cam&&
        Math.hypot(p.mid[0]-q.mid[0],p.mid[1]-q.mid[1])<Math.max(q.radius*.65,q.radius-p.radius*.4)));
      if(!visible.length)continue;
      occupied.push(...visible);hit.cameras=visible.map(p=>p.cam);
    }
    unique.push(hit);
  }
  return unique;
}

export function wideTreeEvidence(sites,lenses,pose,rgba,side,boxes,bottomUp=false,buildings=[]){
  const yaw=pose.heading_deg*Math.PI/180,c=Math.cos(yaw),s=Math.sin(yaw);
  const eye=[pose.east_m,pose.height_m,-pose.north_m];
  const hidden=buildings.length?p=>buildings.some(w=>wallHides(eye,p,w.start,w.end,w.height)):null;
  const obstructions=Array.from({length:6},(_,cam)=>boxes.filter(row=>row[0]===cam&&
    [2,11,12].includes(row[1])&&row[2]>.34));
  const candidates=[];
  for(const [i,site] of sites.entries()){
    const dx=site.world[0]-pose.east_m,dz=site.world[2]+pose.north_m;
    const range=Math.hypot(dx,dz);
    if(range<16 || range>106)continue;
    const x=c*dx+s*dz,z=-s*dx+c*dz,base=site.world[1]-site.height/2;
    const y=base-pose.height_m,h=site.height;
    if(crownBehindWall(site.world,h,eye,hidden))continue;
    const views=[];
    for(const [cam,lens] of lenses.entries()){
      const middle=projectWidePoint(lens.camera,[x,y+.66*h,z]);
      if(!middle||middle.some(v=>v<-.04||v>1.04))continue;
      const read=(offset,height)=>{
        const point=projectWidePoint(lens.camera,[x+offset*z/range,y+height,z-offset*x/range]);
        if(!point)return null;
        const [u,v]=point;
        if(u<0||u>=1||v<0||v>=1)return null;
        if(obstructions[cam].some(row=>row[9]+2.3<range&&u>=row[3]&&u<=row[5]&&v>=row[4]&&v<=row[6]))return null;
        const row=Math.floor(cam/2)*side+Math.floor(v*side);
        const pixelRow=bottomUp?3*side-1-row:row;
        const pos=4*(pixelRow*side*2+(cam%2)*side+Math.floor(u*side));
        const r=rgba[pos],g=rgba[pos+1],b=rgba[pos+2];
        return [g>24&&g-r>3&&g-b>8,(r+2*g+b)/4];
      };
      let inner=0,outer=0,innerCount=0,outerCount=0,lit=0,dark=255;
      let middleLeaves=0;
      for(const layer of [.47,.60,.73,.86])for(const column of [-.64,-.36,-.17,0,.17,.36,.64]){
        const px=read(column*h,layer*h);
        if(!px)continue;
        const [leaf,luminance]=px;
        if(Math.abs(column)>=.36){outer+=leaf;outerCount++;}
        else{
          inner+=leaf;innerCount++;lit=Math.max(lit,luminance);dark=Math.min(dark,luminance);
          if(column===0&&leaf)middleLeaves++;
        }
      }
      const fill=inner/Math.max(1,innerCount),difference=fill-outer/Math.max(1,outerCount);
      const clear=innerCount>=8&&outerCount>=8&&inner>=6&&middleLeaves>=2&&lit-dark>=9&&fill>=.60&&difference>=.26;
      const partial=!clear&&innerCount>=4&&outerCount>=4&&inner>=3&&fill>=.67&&difference>=.25;
      if(clear||partial)views.push({cam,middle,clear,score:.55+.35*fill+.1*difference});
    }
    if(views.length)candidates.push({id:site.key,number:i+1,siteNE:site.siteNE,world:[site.world[0],base,site.world[2]],
      label:4,height:h,range,views,wideTree:true});
  }
  const used=[],hits=[];
  for(const hit of candidates.sort((a,b)=>a.range-b.range)){
    const fresh=hit.views.filter(p=>!used.some(q=>p.cam===q.cam&&
      Math.hypot(p.middle[0]-q.middle[0],p.middle[1]-q.middle[1])<.022));
    if(!fresh.length)continue;
    used.push(...fresh.filter(p=>p.clear));
    hits.push({...hit,partial:!fresh.some(p=>p.clear),score:Math.max(...fresh.map(p=>p.score)),
      cameras:fresh.map(p=>p.cam)});
  }
  return hits;
}

// Test the thin shaft and the wider head at the position predicted by the map.
// Competing parallel lines and foreground masks must not confirm a new lamp.
function lampProfile(project,read){
  const bottom=project(.30),top=project(3.84);
  if(!bottom||!top)return null;
  const dx=top[0]-bottom[0],dy=top[1]-bottom[1],length=Math.hypot(dx,dy);
  if(length<13)return null;
  const nx=-dy/length,ny=dx/length;
  const flank=Math.max(2.0,Math.min(7,.10*length));
  const tolerance=Math.min(5,Math.max(1.25,.10*length));
  const shaft=Array.from({length:11},(_,i)=>project(.54+i*.225)).filter(Boolean);
  const heads=[3.23,3.42,3.60,3.77].map(project).filter(Boolean);
  const sample=(point,side)=>read(point[0]+side*nx,point[1]+side*ny);
  const measure=shift=>{
    let dark=0,light=0,darkSum=0,lightSum=0,usable=0;
    for(const p of shaft){
      const middle=sample(p,shift),left=sample(p,shift-flank),right=sample(p,shift+flank);
      if(![middle,left,right].every(Number.isFinite))continue;
      usable++;
      const d=Math.min(left,right)-middle,b=middle-Math.max(left,right);
      if(d>6){dark++;darkSum+=Math.min(50,d);}
      if(b>6){light++;lightSum+=Math.min(50,b);}
    }
    return dark>=light?{count:dark,value:dark+darkSum/21,usable}:{count:light,value:light+lightSum/21,usable};
  };
  const shifts=[0,-tolerance/2,tolerance/2,-tolerance,tolerance];
  let best=null;
  for(const shift of shifts){
    const view=measure(shift);
    if(!best||view.value>best.value)best={...view,shift};
  }
  if(best.usable<7||best.count<6||best.count/best.usable<.68||best.value<10.8)return null;
  const offset=tolerance+1.7*flank;
  const control=Math.max(measure(-offset).value,measure(offset).value);
  if(best.value-control<3.6)return null;
  let head=0;
  for(const p of heads){
    const left=sample(p,best.shift-.43*flank),right=sample(p,best.shift+.43*flank);
    const outerLeft=sample(p,best.shift-1.4*flank),outerRight=sample(p,best.shift+1.4*flank);
    if((outerLeft-left>5&&outerRight-right>5)||(left-outerLeft>5&&right-outerRight>5))head++;
  }
  return {partial:head<2,score:Math.min(1,.52+.015*best.value+.035*head)};
}

export function wideLampEvidence(sites,lenses,pose,rgba,side,boxes,buildings=[],bottomUp=false){
  const heading=pose.heading_deg*Math.PI/180,c=Math.cos(heading),s=Math.sin(heading);
  const observer=[pose.east_m,pose.height_m,-pose.north_m];
  const vehicles=Array.from({length:lenses.length},(_,cam)=>boxes.filter(r=>r[0]===cam&&[2,11,12].includes(r[1])&&r[2]>.34));
  const hits=[];
  for(const site of sites){
    if(site.label!==8)continue;
    const [east,base,south]=site.world;
    const dx=east-observer[0],dz=south-observer[2],range=Math.hypot(dx,dz);
    if(range<2.5||range>43)continue;
    const x=c*dx+s*dz,z=-s*dx+c*dz,y=base-pose.height_m;
    const views=[];
    for(const [cam,lens] of lenses.entries()){
      const uv=projectWidePoint(lens.camera,[x,y+2,z]);
      if(uv?.every(v=>v>.018&&v<.982))views.push({cam,lens,off:Math.hypot(uv[0]-.5,uv[1]-.5)});
    }
    if(!views.length||buildings.some(w=>wallHides(observer,[east,base+3.65,south],w.start,w.end,w.height)))continue;
    const slant=Math.hypot(range,pose.height_m-base-1.95);
    const cameras=[];
    let score=0,clear=false;
    for(const {cam,lens} of views.sort((a,b)=>a.off-b.off).slice(0,2)){
      const project=h=>{
        const p=projectWidePoint(lens.camera,[x,y+h,z]);
        return p&&[p[0]*side-.5,p[1]*side-.5];
      };
      const read=(u,v)=>{
        const column=Math.round(u),row=Math.round(v);
        if(column<0||row<0||column>=side||row>=side)return NaN;
        if(vehicles[cam].some(b=>b[9]+2.2<slant&&u>=b[3]*side&&u<=b[5]*side&&v>=b[4]*side&&v<=b[6]*side))return NaN;
        const atlasRow=Math.floor(cam/2)*side+row;
        const pixelRow=bottomUp?3*side-1-atlasRow:atlasRow;
        const i=4*(pixelRow*side*2+(cam%2)*side+column);
        return (rgba[i]+2*rgba[i+1]+rgba[i+2])/4;
      };
      const view=lampProfile(project,read);
      if(view){cameras.push(cam);score=Math.max(score,view.score);clear||=!view.partial;}
    }
    if(cameras.length)hits.push({...site,score,range,cameras,partial:!clear,wideLamp:true});
  }
  return hits;
}

export class CameraStreetLandmarks{
  constructor(){this.sightings=new Map();}
  merge(tracks,sites,hits,pose){
    const time=pose.time_s;
    const repeated=time===this.time;
    if(time<this.time)this.sightings.clear();
    this.time=time;
    const present=new Set(sites.map(s=>s.id)),seen=new Set();
    for(const hit of hits){
      if(repeated||seen.has(hit.id))continue;
      seen.add(hit.id);
      const old=this.sightings.get(hit.id),repeat=old&&time-old.time<=1.5;
      if(hit.partial&&(hit.wideLamp||!old?.confirmed))continue;
      const count=repeat?old.count+1:1,far=hit.range>(hit.label===4?38:27);
      const retention=hit.wideTree?7.8:hit.wideLamp?3.2:2.5;
      const lastClear=hit.partial?old.lastClear:time;
      if(time-lastClear>retention)continue;
      this.sightings.set(hit.id,{hit,time,lastClear,count,confirmed:count>=(far?3:2)||Boolean(old?.confirmed&&time-old.lastClear<=retention)});
    }
    const output=[];
    for(const [id,record] of this.sightings){
      const age=time-record.lastClear;
      const retention=record.hit.wideTree?7.8:record.hit.wideLamp?3.2:2.5;
      if(age>retention){this.sightings.delete(id);continue;}
      if(!record.confirmed||!present.has(id))continue;
      const h=record.hit;
      output.push({id,displayId:h.number,label:h.label,siteNE:h.siteNE,world:[h.world[0],h.world[1]+h.height/2,h.world[2]],
        dimensions:{height:h.height},age,remembered:age>0,hits:record.count,cameras:h.cameras,motion:'stationary',
        ...(h.wideTree||h.wideLamp?{kinematic:true,velocity:[0,0,0],displayAlpha:Math.min(1,(retention-age)/(h.wideLamp?1:2.1))}:{}),
        positionKind:'map_optical_landmark'});
    }
    // RGB profiles and independently tracked crowns may identify the same
    // surveyed stem. Use that identity through source changes and keep
    // separate mapped neighbours even when their centres are close.
    const mapped=new Map(output.map(t=>[t.id,t])),other=[];
    for(const t of tracks){
      if(t.label===4&&t.mapKey){
        const current=mapped.get(t.mapKey);
        if(!current||(t.age??0)<current.age)mapped.set(t.mapKey,{...t,id:t.mapKey});
      }else if(!output.some(h=>h.label===t.label&&t.world&&
        Math.hypot(h.world[0]-t.world[0],h.world[2]-t.world[2])<(h.label===4?2.8:1.2)))other.push(t);
    }
    return [...other,...mapped.values()];
  }
}
