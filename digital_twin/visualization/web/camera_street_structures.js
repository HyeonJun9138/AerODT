// Reconstruct upright street structures from observed terrain contacts and
// lens rays. Image coordinates stay in the calibrated fisheye, including at the edge.
const meters=Float32Array.from({length:256},(_,i)=>Math.expm1(i*Math.log(129)/255));
const ground=k=>k===6||k===10;
const quantile=(sorted,q)=>sorted[Math.floor((sorted.length-1)*q)];
const median=v=>quantile(v.slice().sort((a,b)=>a-b),.5);

function wallLine(points){
  const stride=Math.max(1,Math.ceil(points.length/34));
  const tolerance=points.map(p=>.24+.012*Math.hypot(p[0],p[2]));
  let plane,bestCount=6;
  for(let i=0;i<points.length;i+=stride)for(let j=i+stride;j<points.length;j+=stride){
    const a=points[i],b=points[j],dx=b[0]-a[0],dz=b[2]-a[2],length=Math.hypot(dx,dz);
    if(length<2.2)continue;
    const nx=dz/length,nz=-dx/length,offset=a[0]*nx+a[2]*nz;
    let count=0;
    for(let k=0;k<points.length;k++){
      const p=points[k];
      if(Math.abs(p[0]*nx+p[2]*nz-offset)<tolerance[k])count++;
    }
    if(count>bestCount){bestCount=count;plane={nx,nz,offset};}
  }
  if(!plane)return null;
  const best=points.filter((p,k)=>Math.abs(p[0]*plane.nx+p[2]*plane.nz-plane.offset)<tolerance[k]);
  let x=0,z=0;
  for(const p of best){x+=p[0];z+=p[2];}
  x/=best.length;z/=best.length;
  let xx=0,xz=0,zz=0;
  for(const p of best){xx+=(p[0]-x)**2;xz+=(p[0]-x)*(p[2]-z);zz+=(p[2]-z)**2;}
  const yaw=.5*Math.atan2(2*xz,zz-xx),s=Math.sin(yaw),c=Math.cos(yaw);
  const along=best.map(p=>s*p[0]+c*p[2]).sort((a,b)=>a-b);
  const lo=quantile(along,.025),hi=quantile(along,.975);
  if(hi-lo<2.0)return null;
  return {s,c,lo,hi,offset:c*x-s*z,yaw,inliers:new Set(best)};
}

function visibleDepthWall(sample,packed,intervals,point,origin){
  const points=[];
  const stride=Math.max(1,Math.ceil(sample.length/96));
  for(let i=0;i<sample.length;i+=stride){
    const {ray,k}=sample[i],range=meters[packed[k+1]];
    const width=meters[intervals[k+1]]-meters[intervals[k]];
    if(range>=2&&range<=27&&width>=0&&width<=Math.max(1.5,.45*range)&&packed[k+2]>=.76*255)
      points.push(point(ray,range));
  }
  return points.length>=24?uprightWall(points,origin,20,.64):null;
}

function uprightWall(points,origin,minSupport,fraction){
  if(points.length<minSupport)return null;
  const line=wallLine(points);
  if(!line||line.inliers.size<Math.max(minSupport,fraction*points.length))return null;
  const {s,c,offset,lo,hi}=line;
  const relative=offset-c*origin[0]+s*origin[2];
  if(Math.abs(relative)<2)return null;
  const support=[...line.inliers],heights=support.map(p=>p[1]).sort((a,b)=>a-b);
  const base=quantile(heights,.04),top=quantile(heights,.96);
  if(top-base<2||hi-lo<2.5)return null;
  // A sloping road or roof spans several heights along its length. A facade
  // also spans those heights within individual strips of its measured plane.
  const bands=[[],[],[]];
  for(const p of support){
    const u=(s*p[0]+c*p[2]-lo)/(hi-lo);
    bands[Math.max(0,Math.min(2,Math.floor(3*u)))].push(p[1]);
  }
  if(bands.filter(ys=>ys.length>=Math.ceil(minSupport/4)&&Math.max(...ys)-Math.min(...ys)>.55*(top-base)).length<2)return null;
  return {...line,base,top,relative};
}

export function observeStreetStructures(cam,size,packed,intervals,lens,pose,mesh,axes,wallMasks,parallax,elevation=null){
  const height=pose.height_m+lens.origin[1];
  if(height<=.8||height>32)return [];
  const ox=cam%2*size,oy=Math.floor(cam/2)*size,origin=lens.origin;
  const at=(x,y)=>4*((y+oy)*2*size+ox+x);
  const withinDepth=(k,d)=>d>=meters[intervals[k]]*.8-.55&&d<=meters[intervals[k+1]]*1.2+.55;
  const point=(ray,d)=>[origin[0]+ray[0]*d,origin[1]+ray[1]*d,origin[2]+ray[2]*d];
  function groundHit(k,ray){
    if(!ray||ray[1]>=-.035)return null;
    let d=-height/ray[1];
    if(elevation){
      for(let i=0;i<4;i++){
        const terrain=elevation(origin[0]+ray[0]*d,origin[2]+ray[2]*d);
        if(!Number.isFinite(terrain))break;
        const next=(terrain-height)/ray[1],change=Math.abs(next-d);
        d=next;if(change<.04)break;
      }
    }
    return d>=1&&d<=32&&withinDepth(k,d)?point(ray,d):null;
  }
  const projections=[],step=3,n=Math.ceil(size/step),labels=new Uint8Array(n*n);
  const components=wallMasks?new Int32Array(n*n):null;
  if(components)wallMasks[cam]=(seed,p)=>{
    const uv=lens.pixel(p);
    if(!uv)return false;
    const [x,y]=uv.map(v=>Math.round(v/step));
    if(x<0||x>=n||y<0||y>=n||components[y*n+x]!==seed+1)return false;
    return withinDepth(at(x*step,y*step),Math.hypot(p[0]-origin[0],p[1]-origin[1],p[2]-origin[2]));
  };
  const limits=[-step,0,step],queue=new Int32Array(n*n),objects=[];
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const k=at(x*step,y*step),cl=packed[k],conf=packed[k+2]/255;
    if(cl===5&&conf>.67||cl===8&&conf>.36)labels[y*n+x]=cl;
  }
  for(let seed=0;seed<labels.length;seed++){
    const label=labels[seed];if(!label)continue;
    queue[0]=seed;labels[seed]=0;let last=1;
    for(let i=0;i<last;i++){
      const v=queue[i],x=v%n;
      for(const next of [x?v-1:-1,x<n-1?v+1:-1,v-n,v+n]){
        if(next<0||next>=labels.length||labels[next]!==label)continue;
        labels[next]=0;queue[last++]=next;
      }
    }
    if(last<(label===5?35:4))continue;
    if(label===5&&components)for(let i=0;i<last;i++)components[queue[i]]=seed+1;
    const edge=[],sample=[],box=[size,size,0,0],sampleStep=Math.max(1,Math.ceil(last/500));
    for(let i=0;i<last;i++){
      const v=queue[i],x=v%n*step,y=Math.floor(v/n)*step;
      box[0]=Math.min(box[0],x);box[1]=Math.min(box[1],y);box[2]=Math.max(box[2],x);box[3]=Math.max(box[3],y);
      const k=at(x,y);
      if(i%sampleStep===0){
        const ray=lens.direction(y*size+x);if(ray)sample.push({ray,k,x,y});
      }
      let foot;
      for(const dy of limits){
        if(foot)break;
        for(const dx of limits){
          const u=x+dx,v=y+dy;
          if(u<0||u>=size||v<0||v>=size||!ground(packed[at(u,v)])||packed[at(u,v)+2]<.66*255)continue;
          const surfaceRay=lens.direction(y*size+x),roadRay=lens.direction(v*size+u);
          if(!surfaceRay||!roadRay||roadRay[1]>=surfaceRay[1]-.0005)continue;
          let contactX=x,contactY=y,roadX=u,roadY=v;
          for(let k=1;k<=step;k++){
            const sx=Math.round(x+dx*k/step),sy=Math.round(y+dy*k/step);
            if(ground(packed[at(sx,sy)])){roadX=sx;roadY=sy;break;}
            contactX=sx;contactY=sy;
          }
          const a=lens.direction(contactY*size+contactX),b=lens.direction(roadY*size+roadX);
          if(!a||!b)continue;
          const ray=a.map((v,i)=>(v+b[i])*.5),p=groundHit(at(u,v),ray);
          if(p&&withinDepth(k,Math.hypot(p[0]-origin[0],p[1]-origin[1],p[2]-origin[2]))){foot=p;break;}
        }
      }
      if(foot)edge.push(foot);
    }
    if(!sample.length)continue;
    function proposal(center,dimensions,yaw,type,q){
      const range=Math.hypot(...center);
      return {p:center,label,cam,range,area:last,box,positionKind:type,reliable:true,q,
        measurement:{center,dimensions,yaw,kind:'visible',axisKnown:label===5,signed:false},surfaceIds:[]};
    }
    if(label===8){
      if(edge.length<2)continue;
      // The side of a pole can border road pixels along its full length. The
      // lowest observed contact rays give the nearest plausible common base.
      edge.sort((a,b)=>Math.hypot(a[0]-origin[0],a[2]-origin[2])-Math.hypot(b[0]-origin[0],b[2]-origin[2]));
      const foot=edge.slice(0,Math.min(5,Math.ceil(edge.length*.20)+1));
      const x=median(foot.map(p=>p[0])),z=median(foot.map(p=>p[2])),dx=x-origin[0],dz=z-origin[2];
      const r=Math.hypot(dx,dz),ys=[],sides=[];
      if(r<1||r>26)continue;
      for(const {ray,k} of sample){
        const t=r*r/(ray[0]*dx+ray[2]*dz);
        if(t<=0||t>35||!withinDepth(k,t))continue;
        const p=point(ray,t);ys.push(p[1]);sides.push(((p[0]-x)*dz-(p[2]-z)*dx)/r);
      }
      if(ys.length<4)continue;
      ys.sort((a,b)=>a-b);sides.sort((a,b)=>a-b);
      const base=median(foot.map(p=>p[1])),top=quantile(ys,.96),h=top-base,w=quantile(sides,.90)-quantile(sides,.10);
      if(h<1.35||h>13||quantile(ys,.10)>base+.55*h||w>.7*h)continue;
      objects.push(proposal([x,(base+top)/2,z],{height:h,length:w,width:0},0,'pole_ground',.82));
      continue;
    }
    let remaining=edge;
    const before=objects.length;
    for(let i=0;i<2&&remaining.length>=7;i++){
      const line=wallLine(remaining);if(!line)break;
      remaining=remaining.filter(p=>!line.inliers.has(p));
      const {s,c,offset,yaw}=line,relative=offset-c*origin[0]+s*origin[2];
      const base=median([...line.inliers].map(p=>p[1]));
      const extension=Math.min(7,1.5+.45*(line.hi-line.lo));
      let lo=line.lo-extension,hi=line.hi+extension;
      if(Math.abs(relative)<1.2)continue;
      const clip=(ray,k)=>{
        const t=relative/(c*ray[0]-s*ray[2]);
        if(t<1||t>32||!withinDepth(k,t))return null;
        const p=point(ray,t),along=s*p[0]+c*p[2];
        if(along<lo-.35||along>hi+.35||p[1]<base-.4||p[1]>26)return null;
        return p;
      };
      const surface=sample.map(({ray,k})=>clip(ray,k)).filter(Boolean);
      if(surface.length<12)continue;
      const ys=surface.map(p=>p[1]).sort((a,b)=>a-b),top=quantile(ys,.965);
      if(top-base<1.6||quantile(ys,.30)>base+Math.max(2.5,.70*(top-base)))continue;
      const support=surface.map(p=>s*p[0]+c*p[2]).sort((a,b)=>a-b);
      lo=Math.min(line.lo,quantile(support,.03));hi=Math.max(line.hi,quantile(support,.97));
      const along=(lo+hi)/2,center=[s*along+c*offset,(top+base)/2,c*along-s*offset];
      const object=proposal(center,{length:hi-lo,width:0,height:top-base},yaw,'wall_ground',.90);
      object.wallFace={cam,seed,source:object.positionKind,base,top,x:s*lo+c*offset,z:c*lo-s*offset,
        endX:s*hi+c*offset,endZ:c*hi-s*offset,s,c};
      objects.push(object);
      projections.push({box,clip,top,base});
    }
    if(parallax||objects.length===before){
      let stereoWall;
      if(parallax){
        const support=[],stride=Math.max(1,Math.ceil(sample.length/160));
        for(let i=0;i<sample.length;i+=stride){
          const {x,y,ray,k}=sample[i];
          if(packed[k+2]<.82*255)continue;
          const distance=parallax(cam,x,y);
          if(distance)support.push(point(ray,distance));
        }
        stereoWall=uprightWall(support,origin,10,.52);
      }
      if(objects.length>before){
        if(!stereoWall)continue;
        const alreadySeen=objects.slice(before);
        const distinct=[...stereoWall.inliers].filter(p=>!alreadySeen.some(({wallFace:f})=>{
          const x=p[0]-f.x,z=p[2]-f.z,u=f.s*x+f.c*z;
          return Math.abs(f.c*x-f.s*z)<.65&&u>=-.5&&u<=Math.hypot(f.endX-f.x,f.endZ-f.z)+.5&&
            p[1]>=f.base-.4&&p[1]<=f.top+.4;
        }));
        // The same connected silhouette can include a second wall behind a
        // courtyard. Keep only the finite strip supported beyond known faces.
        stereoWall=uprightWall(distinct,origin,10,.70);
        if(!stereoWall)continue;
      }
      const wall=stereoWall||visibleDepthWall(sample,packed,intervals,point,origin);
      if(!wall)continue;
      const {s,c,lo,hi,offset,yaw,base,top,relative}=wall,mid=(lo+hi)/2;
      const center=[s*mid+c*offset,(base+top)/2,c*mid-s*offset];
      const obj=proposal(center,{length:hi-lo,width:0,height:top-base},yaw,
        stereoWall?'wall_parallax':'wall_depth',stereoWall ? .86 : .75);
      obj.wallFace={cam,seed,source:obj.positionKind,base,top,x:s*lo+c*offset,z:c*lo-s*offset,endX:s*hi+c*offset,endZ:c*hi-s*offset,s,c};
      const clip=(ray,k)=>{
        const d=relative/(c*ray[0]-s*ray[2]);
        if(!(d>=2&&d<=27))return null;
        if(stereoWall&&components){
          const pixel=k/4,x=pixel%(2*size)-ox,y=Math.floor(pixel/(2*size))-oy;
          if(components[Math.round(y/step)*n+Math.round(x/step)]!==seed+1)return null;
        }
        if(!stereoWall&&(!withinDepth(k,d)||Math.abs(meters[packed[k+1]]-d)>Math.max(.65,.10*d)))return null;
        const p=point(ray,d),u=s*p[0]+c*p[2];
        return u>=lo&&u<=hi?p:null;
      };
      objects.push(obj);projections.push({box,clip,top,base});
    }
  }
  // The same classified, metrically supported photo triangles are seen in both
  // object views. The atlas is the original exposure and unobserved areas stay empty.
  if(mesh){
    const stride=8,cols=Math.ceil(size/stride),ids=new Int32Array(cols*cols).fill(-1),owners=new Int16Array(cols*cols);
    for(let v=0;v<cols;v++)for(let u=0;u<cols;u++){
      const x=u*stride,y=v*stride,k=at(x,y),cl=packed[k],j=v*cols+u;
      if(!ground(cl)&&cl!==5||packed[k+2]<.7*255)continue;
      const ray=lens.direction(y*size+x);if(!ray)continue;
      const dot=a=>ray[0]*a[0]+ray[1]*a[1]+ray[2]*a[2];
      if(axes&&axes.some((a,i)=>i!==cam&&dot(a)>dot(axes[cam])))continue;
      let p=null,owner=0;
      if(ground(cl)){p=groundHit(k,ray);owner=1;}
      else for(let i=0;i<projections.length;i++){
        const {box,clip,top,base}=projections[i];
        if(x<box[0]||x>box[2]||y<box[1]||y>box[3])continue;
        p=clip(ray,k);if(p&&p[1]<=top+.2&&p[1]>=base-.25){owner=i+2;break;}p=null;
      }
      if(!p)continue;
      ids[j]=mesh.positions.length/3;owners[j]=owner;
      mesh.positions.push(...p);mesh.uv.push((ox+x+.5)/(2*size),(oy+y+.5)/(2*size));
      if(!u||!v)continue;
      const face=(a,b)=>{
        if(ids[a]<0||ids[b]<0||owners[a]!==owner||owners[b]!==owner)return;
        mesh.indices.push(ids[a],ids[b],ids[j]);
      };
      face(j-1,j-cols-1);face(j-cols-1,j-cols);
    }
  }
  return objects;
}

