import {projectWidePoint,wideTrafficLenses} from './camera_wide_traffic.js';
import {vehicleShapes} from './camera_vehicle_fit.js';
import {frameAt,toWorld} from './drone_observed_map.js';
import {landingPadMarking} from './landing_pad_marking.js';

const rad=Math.PI/180;
const exposureHistory=8;
const exposureAgeS=2;
const anchorOffset=landingPadMarking.anchorOffset;
const inside=(u,v)=>Number.isFinite(u)&&Number.isFinite(v)&&u>=0&&u<=1&&v>=0&&v<=1;
const gap=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);

// The landing trial has a level launch floor. Translate the leveled
// [right, up, -forward] camera basis to and from launch-local [north, east].
function groundCamera(pose){
  const {north_m,east_m,height_m,heading_deg,pitch_deg,roll_deg}=pose??{};
  if(![north_m,east_m,height_m,heading_deg,pitch_deg,roll_deg].every(Number.isFinite))return null;
  let lens;
  try{lens=wideTrafficLenses(pose)[1];}catch{return null;}
  const height=height_m+lens.origin[1];
  if(!(height>.025))return null;
  const angle=heading_deg*rad,c=Math.cos(angle),s=Math.sin(angle);
  function at(u,v){
    if(!inside(u,v))return null;
    const ray=lens.ray(u,v);
    if(!(ray[1]<-.06))return null;
    const range=-height/ray[1];
    const right=lens.origin[0]+range*ray[0],forward=-lens.origin[2]-range*ray[2];
    return [north_m+forward*c-right*s,east_m+forward*s+right*c];
  }
  function project([north,east]){
    const n=north-north_m,e=east-east_m;
    return projectWidePoint(lens.camera,[e*c-n*s,-height_m,-(n*c+e*s)]);
  }
  return {at,project};
}

function validFrame(frame){
  const {data,width,height,channels}=frame??{};
  return (data instanceof Uint8Array||data instanceof Uint8ClampedArray)&&
    Number.isInteger(width)&&width>1&&Number.isInteger(height)&&height>1&&
    (channels===3||channels===4)&&data.length===width*height*channels;
}

function pixelLuma(data,i,channels){
  if(channels===4&&data[i+3]<128)return NaN;
  return .2126*data[i]+.7152*data[i+1]+.0722*data[i+2];
}

function lumaAt({data,width,height,channels},u,v){
  const x=u*width-.5,y=v*height-.5,i=Math.floor(x),j=Math.floor(y);
  if(i<0||j<0||i>=width-1||j>=height-1)return NaN;
  const a=x-i,b=y-j,p=channels*(j*width+i),stride=channels*width;
  const high=pixelLuma(data,p,channels)*(1-a)+pixelLuma(data,p+channels,channels)*a;
  const low=pixelLuma(data,p+stride,channels)*(1-a)+pixelLuma(data,p+stride+channels,channels)*a;
  return high*(1-b)+low*b;
}

function launchLens(lens,frame){
  const {c,s}=frame;
  const rotate=([x,y,z])=>[c*x-s*z,y,s*x+c*z];
  const {axis,up,right,tangent}=lens.camera;
  return {origin:toWorld(lens.origin,frame),axis:rotate(axis),up:rotate(up),right:rotate(right),tangent,
    ray:(u,v)=>rotate(lens.ray(u,v))};
}

function pointAtHeight(origin,ray,height){
  const range=(height-origin[1])/ray[1];
  return range>.05&&range<70?[origin[0]+ray[0]*range,height,origin[2]+ray[2]*range]:null;
}

function groundProposal(row,camera,area){
  const [cam,label,,left,top,right,bottom,u,v,range]=row,shape=vehicleShapes.get(label);
  if(!camera||!shape||!(right>left&&bottom>top)||![u,v].every(Number.isFinite))return null;
  const ray=camera.ray(u,v),middle=camera.ray((left+right)/2,(top+bottom)/2);
  const midpoint=pointAtHeight(camera.origin,ray,.5*shape.height);
  const measured=range>0&&camera.origin.map((value,i)=>value+range*ray[i]);
  const points=[midpoint,measured,pointAtHeight(camera.origin,ray,0),pointAtHeight(camera.origin,middle,0)];
  if(!points.some(p=>p&&Math.hypot(p[0]-area.east_m,p[2]+area.north_m)<=area.radius_m))return null;
  return {cam,label,row,shape,ray,center:midpoint??measured};
}

// The interior supplies several independent texture patches. Use the same
// pixels for comparisons at each height, including the floor.
function evidencePatches({image,camera},row){
  const {width,height,channels,data}=image,[,,,left,top,right,bottom]=row;
  const patches=[],w=(right-left)*width,h=(bottom-top)*height;
  if(w<10||h<10)return patches;
  const dx=Math.max(1,Math.min(3,Math.floor(w/13))),dy=Math.max(1,Math.min(3,Math.floor(h/13)));
  const offsets=[[0,0],[-dx,0],[dx,0],[0,-dy],[0,dy],[-dx,-dy],[dx,dy]];
  for(let j=0;j<7;j++)for(let i=0;i<7;i++){
    const x=Math.floor(left*width+w*(.13+.74*i/6)),y=Math.floor(top*height+h*(.13+.74*j/6));
    if(x-dx<0||y-dy<0||x+dx>=width||y+dy>=height)continue;
    const values=offsets.map(([a,b])=>pixelLuma(data,channels*((y+b)*width+x+a),channels));
    const contrast=Math.max(...values)-Math.min(...values);
    if(!(contrast>=18))continue;
    const rays=offsets.map(([a,b])=>camera.ray((x+a+.5)/width,(y+b+.5)/height));
    patches.push({rays,values,contrast});
  }
  return patches;
}

function projectPatch(origin,patch,prior,height,east=0,south=0){
  let u0,v0,total=0;
  for(let i=0;i<patch.rays.length;i++){
    const point=pointAtHeight(origin,patch.rays[i],height);
    if(!point)return null;
    point[0]+=east;point[2]+=south;
    const uv=projectWidePoint(prior.camera,point);
    if(!uv)return null;
    const value=lumaAt(prior.image,...uv);
    if(!Number.isFinite(value))return null;
    total+=Math.abs(value-patch.values[i]);
    if(i===0)[u0,v0]=uv;
  }
  return {u:u0,v:v0,error:total/patch.rays.length};
}

function bodyMotion(current,prior,proposal,other,height){
  if(!other)return null;
  const a=pointAtHeight(current.camera.origin,proposal.ray,height),b=pointAtHeight(prior.camera.origin,other.ray,height);
  if(!a||!b)return null;
  const east=b[0]-a[0],south=b[2]-a[2],travel=Math.hypot(east,south);
  return travel>=.14&&travel<=.35+14*(current.time-prior.time)?[east,south]:null;
}

function bodyEvidence(current,prior,proposal,patches){
  const origin=current.camera.origin,previous=prior.camera.origin,age=current.time-prior.time;
  if(age<=0||patches.length<5)return false;
  const baseline=Math.hypot(origin[0]-previous[0],origin[1]-previous[1],origin[2]-previous[2]);
  // A parked object can match a distinct viewpoint even after a long hover.
  // Only the moving comparison needs a short, bounded time interval.
  const stationary=baseline>=.28;
  let peer=null,nearest=Infinity;
  if(age<=.56&&proposal.center)for(const candidate of prior.proposals){
    if(candidate.label!==proposal.label||!candidate.center)continue;
    const dist=gap([proposal.center[0],proposal.center[2]],[candidate.center[0],candidate.center[2]]);
    if(dist<nearest&&dist<.8+14*age){peer=candidate;nearest=dist;}
  }
  if(!stationary&&!peer)return false;
  const floor=patches.map(patch=>{
    const projected=projectPatch(origin,patch,prior,0);
    const a=projectPatch(origin,patch,prior,-.10)?.error??Infinity;
    const b=projectPatch(origin,patch,prior,.12)?.error??Infinity;
    return projected&&{...projected,error:Math.min(a,b,projected.error)};
  });
  const raisedMin=Math.max(5,Math.ceil(patches.length*.30));
  const movingMin=Math.max(7,Math.ceil(patches.length*.42));
  for(const factor of [.32,.44,.56,.68,.80,.92,1.02]){
    const height=factor*proposal.shape.height;
    const motion=bodyMotion(current,prior,proposal,peer,height);
    const staticOffsets=stationary?[[0,0,raisedMin]]:[];
    const offsets=motion?[...staticOffsets,[...motion,movingMin]]:staticOffsets;
    for(const [east,south,needed] of offsets){
      let votes=0;
      for(let i=0;i<patches.length;i++){
        const lower=floor[i],patch=patches[i];
        // Ground textures are registered before considering either a raised
        // surface or a rigid translation of the same crop.
        if(lower&&lower.error<Math.max(10,.34*patch.contrast))continue;
        const raised=projectPatch(origin,patch,prior,height,east,south);
        if(!raised||raised.error>Math.min(17,6+.25*patch.contrast))continue;
        if(lower&&(raised.error*1.65+4>=lower.error||Math.hypot((raised.u-lower.u)*prior.image.width,
          (raised.v-lower.v)*prior.image.height)<2.0))continue;
        if(++votes>=needed)return true;
      }
    }
  }
  return false;
}

// In the designated level survey area a car or van box earns a measurement by
// matching raised or genuinely displaced texture in another exposure. The
// detector's inferred range and traffic motion state are only proposal inputs.
export class LandingVehicleEvidence {
  constructor(){this.history=new Map();}
  filter(rows,pose,lenses,area,readLens){
    if(!area||![area.north_m,area.east_m,area.radius_m].every(Number.isFinite)||area.radius_m<=0)return rows;
    const {time_s:time}=pose;
    if(time<this.lastTime||area.east_m!==this.area?.east_m||area.north_m!==this.area?.north_m||area.radius_m!==this.area?.radius_m){
      this.history.clear();this.area=area;
    }
    this.lastTime=time;
    const frame=frameAt(pose),views=new Map(),unverified=new Set();
    for(const row of rows){
      const [cam,label]=row;
      if(!lenses[cam]||(label!==2&&label!==11))continue;
      if(!views.has(cam))views.set(cam,{camera:launchLens(lenses[cam],frame),time,proposals:[]});
      const view=views.get(cam),proposal=groundProposal(row,view.camera,area);
      if(proposal){unverified.add(row);view.proposals.push(proposal);}
    }
    for(const [cam,current] of views){
      if(!current.proposals.length)continue;
      current.image=readLens(cam);
      if(!validFrame(current.image))continue;
      const history=this.history.get(cam)??{anchors:[]};
      const references=[...new Set([history.recent,...history.anchors])].filter(Boolean);
      for(const proposal of current.proposals){
        const patches=evidencePatches(current,proposal.row);
        if(references.some(prior=>bodyEvidence(current,prior,proposal,patches)))unverified.delete(proposal.row);
      }
      const anchor=history.anchors[0],origin=current.camera.origin;
      const keyFrame=!anchor||Math.hypot(...origin.map((value,i)=>value-anchor.camera.origin[i]))>=.42;
      if(keyFrame||time-(history.recent?.time??-Infinity)>=.12){
        // The capture lane can transfer and recycle its RGB storage on return.
        current.image={...current.image,data:current.image.data.slice()};
        history.recent=current;
        if(keyFrame){history.anchors.unshift(current);history.anchors.length=Math.min(history.anchors.length,4);}
        this.history.set(cam,history);
      }
    }
    return unverified.size?rows.filter(row=>!unverified.has(row)):rows;
  }
}

function inkKind(r,g,b){
  if(g>85&&b>105&&Math.min(g,b)>r+37&&b>g-33&&b<g+74)return 1;
  if(r>138&&g>71&&r>g+23&&g>b+34)return 2;
  return 0;
}

// Pixel components are separated before geometry; the scene must supply
// four small colored marks with the right metric arrangement on the floor.
function anchorComponents({data,width,height,channels},camera,{labels,queue}){
  for(let j=0,i=0;j<labels.length;j++,i+=channels){
    labels[j]=channels===4&&data[i+3]<128?0:inkKind(data[i],data[i+1],data[i+2]);
  }
  const out=[[],[],[]];
  for(let i=0;i<labels.length;i++){
    const color=labels[i];
    if(!color)continue;
    let length=1,xSum=0,ySum=0,minX=width,maxX=-1,minY=height,maxY=-1;
    queue[0]=i;
    labels[i]=0;
    for(let cursor=0;cursor<length;cursor++){
      const p=queue[cursor],x=p%width,y=Math.floor(p/width);
      xSum+=x;ySum+=y;
      minX=Math.min(minX,x);maxX=Math.max(maxX,x);
      minY=Math.min(minY,y);maxY=Math.max(maxY,y);
      if(x&&labels[p-1]===color){labels[p-1]=0;queue[length++]=p-1;}
      if(x+1<width&&labels[p+1]===color){labels[p+1]=0;queue[length++]=p+1;}
      if(y&&labels[p-width]===color){labels[p-width]=0;queue[length++]=p-width;}
      if(y+1<height&&labels[p+width]===color){labels[p+width]=0;queue[length++]=p+width;}
    }
    if(length<8||length>labels.length*.037||minX<1||minY<1||maxX>=width-1||maxY>=height-1)continue;
    const w=maxX-minX+1,h=maxY-minY+1;
    if(Math.min(w,h)<2||Math.max(w,h)>3*Math.min(w,h)||length<.36*w*h)continue;
    const point=camera.at((xSum/length+.5)/width,(ySum/length+.5)/height);
    if(point)out[color].push({point,pixels:length});
  }
  return out.slice(1).map(components=>components.sort((a,b)=>b.pixels-a.pixels).slice(0,24).map(c=>c.point));
}

function inPolygon(polygon,x,y){
  let inside=false;
  for(let j=0,k=polygon.length-1;j<polygon.length;k=j++){
    const [a,b]=polygon[j],[c,d]=polygon[k];
    if((b>y)!==(d>y)&&x<(c-a)*(y-b)/(d-b)+a)inside=!inside;
  }
  return inside;
}

// Small guard bands around the stroke contours make the comparison tolerant
// to antialiasing, perspective and subpixel shifts in the corners.
const stencilSamples=[];
for(let row=-11;row<=11;row++)for(let col=-9;col<=9;col++){
  const x=.026*col,y=.026*row,colors={};
  for(const [symbol,polygon] of Object.entries(landingPadMarking.glyphs)){
    const center=inPolygon(polygon,x,y);
    const nearby=[[-.016,0],[.016,0],[0,-.016],[0,.016]];
    if(nearby.every(([dx,dy])=>inPolygon(polygon,x+dx,y+dy)===center))colors[symbol]=center;
  }
  stencilSamples.push({x,y,colors});
}

function classifyStencil(frame,camera,center,right,down){
  function sample(x,y){
    const uv=camera.project(center.map((n,i)=>n+x*right[i]+y*down[i]));
    return uv?lumaAt(frame,...uv):NaN;
  }
  const background=[sample(-.26,0),sample(.26,0),sample(0,-.30),sample(0,.30)];
  if(!background.every(Number.isFinite))return null;
  const base=background.sort((a,b)=>a-b)[1];
  const levels=stencilSamples.map(({x,y})=>sample(x,y));
  if(!levels.every(Number.isFinite))return null;
  const peak=Math.max(...levels),contrast=peak-base;
  if(contrast<65)return null;
  const threshold=base+.55*contrast;
  const scores=Object.keys(landingPadMarking.glyphs).map(source=>{
    let light=0,dark=0,rightLight=0,rightDark=0;
    for(let i=0;i<levels.length;i++){
      const expected=stencilSamples[i].colors[source];
      if(expected===true){light++;if(levels[i]>threshold)rightLight++;}
      if(expected===false){dark++;if(levels[i]<=threshold)rightDark++;}
    }
    return {source,confidence:.5*(rightLight/light+rightDark/dark)};
  }).sort((a,b)=>b.confidence-a.confidence);
  const [best,other]=scores;
  return best.confidence>=.85&&best.confidence-other.confidence>=.12?best:null;
}

function findMarkers(frame,camera,scratch){
  const [cyan,amber]=anchorComponents(frame,camera,scratch),markers=[];
  for(const a of amber){
    const edges=cyan.map(point=>{
      const vector=[point[0]-a[0],point[1]-a[1]];
      return {point,vector,length:Math.hypot(...vector)};
    }).filter(({length})=>length>=.55&&length<=5.5);
    for(const {point:b,vector:x,length:w} of edges)for(const {point:c,vector:y,length:h} of edges){
      const cross=x[0]*y[1]-x[1]*y[0];
      if(cross<.95*w*h||Math.abs(w-h)>.18*Math.max(w,h))continue;
      const corner=[b[0]+c[0]-a[0],b[1]+c[1]-a[1]],tolerance=.13*(w+h)/2;
      const d=cyan.find(p=>p!==b&&p!==c&&gap(p,corner)<tolerance);
      if(!d)continue;
      const center=a.map((n,i)=>(n+b[i]+c[i]+d[i])/4);
      const right=a.map((n,i)=>(b[i]+d[i]-n-c[i])/(4*anchorOffset));
      const down=a.map((n,i)=>(c[i]+d[i]-n-b[i])/(4*anchorOffset));
      const classification=classifyStencil(frame,camera,center,right,down);
      if(!classification)continue;
      const [u,v]=camera.project(center),[north_m,east_m]=center;
      const found=markers.findIndex(m=>Math.hypot(m.north_m-north_m,m.east_m-east_m)<.24);
      const marker={...classification,north_m,east_m,u,v};
      if(found===-1)markers.push(marker);
      else if(markers[found].confidence<marker.confidence)markers[found]=marker;
    }
  }
  return markers;
}

const average=values=>values.reduce((total,x)=>total+x,0)/values.length;

function referencePatch({frame,camera,sequence},u,v){
  const center=camera.at(u,v);
  if(!center||!Number.isFinite(lumaAt(frame,u,v)))return null;
  for(const spacing of [3,5]){
    const points=[],lumas=[];
    for(let y=-4;y<=4;y++)for(let x=-4;x<=4;x++){
      const a=u+x*spacing/frame.width,b=v+y*spacing/frame.height;
      const point=camera.at(a,b),luma=lumaAt(frame,a,b);
      if(point&&Number.isFinite(luma)){points.push(point);lumas.push(luma);}
    }
    if(points.length<70)continue;
    const mean=average(lumas),deltas=lumas.map(value=>value-mean);
    const sigma=Math.sqrt(average(deltas.map(value=>value*value)));
    if(sigma>=4)return {sequence,center,points,mean,sigma,normalized:deltas.map(value=>value/sigma)};
  }
  return null;
}

function trackPoint(frame,camera,reference){
  const center=camera.project(reference.center),pixels=reference.points.map(point=>camera.project(point));
  if(!center||pixels.some(uv=>!uv||!inside(...uv)))return null;
  let best=null;
  const count=pixels.length;
  for(let y=-2;y<=2;y++)for(let x=-2;x<=2;x++){
    const du=x/frame.width,dv=y/frame.height;
    let total=0,squares=0,weighted=0;
    for(let i=0;i<count;i++){
      const [u,v]=pixels[i],sample=lumaAt(frame,u+du,v+dv);
      total+=sample;squares+=sample*sample;weighted+=sample*reference.normalized[i];
    }
    const mean=total/count,sigma=Math.sqrt(squares/count-mean*mean);
    if(!(sigma>reference.sigma*.45&&sigma<reference.sigma*2.2&&Math.abs(mean-reference.mean)<26))continue;
    const confidence=Math.min(1,weighted/(count*sigma));
    const score=confidence-.018*Math.hypot(x,y);
    if(confidence>=.88&&(!best||score>best.score))best={confidence,score,u:center[0]+du,v:center[1]+dv};
  }
  if(!best)return null;
  const {u,v,confidence}=best,position=camera.at(u,v);
  return position?{source:'point',north_m:position[0],east_m:position[1],u,v,confidence}:null;
}

export class LandingOptics {
  #lastSequence=-1;
  #frames=[];
  #selected=null;
  #scratch=null;

  clearSelection(){this.#selected=null;}

  select(selection){
    const {sequence,u,v}=selection??{};
    this.clearSelection();
    const exposure=this.#frames.find(frame=>frame.sequence===sequence);
    if(!exposure||!inside(u,v)||this.#frames.at(-1).time-exposure.time>exposureAgeS)return false;
    this.#selected=referencePatch(exposure,u,v);
    return this.#selected!==null;
  }

  observe(frame,pose,sequence){
    const unavailable={markers:[],point:null};
    if(!Number.isSafeInteger(sequence)||sequence<=this.#lastSequence)return unavailable;
    this.#lastSequence=sequence;
    const camera=groundCamera(pose);
    if(!camera||!validFrame(frame))return unavailable;
    // The original sensor bytes may be transferred back to the camera pool.
    this.#frames.push({frame:{...frame,data:new Uint8Array(frame.data)},camera,sequence,time:pose.time_s});
    if(this.#frames.length>exposureHistory)this.#frames.shift();

    const size=frame.width*frame.height;
    if(this.#scratch?.labels.length!==size)this.#scratch={labels:new Uint8Array(size),queue:new Uint32Array(size)};
    const markers=findMarkers(frame,camera,this.#scratch);
    const reference=this.#selected;
    const point=reference&&sequence>reference.sequence?trackPoint(frame,camera,reference):null;
    return {markers,point};
  }
}
