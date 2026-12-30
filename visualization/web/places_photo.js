// What the photograph itself shows under each mapped shape: its colour, where a path really runs beside its mapped
// line, which corner of a ball field is home. So the drawing agrees with the picture it lies on, and only sharpens it.
// Where the photograph is missing the painter keeps colours of its own. Runs in places_worker.js.
import {photoTone,plantShare} from './photo_tone.js';
import {SHAPE,ontoSheet,squareBounds,turnOf,unveiled,veiled} from './places_paint.js';

export const photoAddress=(level,x,y)=>`/api/visualization/vworld/tiles/Satellite/${level}/${y}/${x}.jpeg?v=2`;
// The pictures are the ones the globe shows there itself, so most come from the browser's own store.
export async function openPhotograph(tile,x,y,{fine=true,board,load=async url=>{
  // The four rough ones are the globe's own and are wanted now; behind all its other requests a flight never got them.
  const answer=await fetch(url,{priority:fine?'low':'auto'});
  if(!answer.ok)throw new Error('no photograph');
  return createImageBitmap(await answer.blob());
}}){
  const step=fine?2:1,n=2**step,size=256*n,level=15+step;
  const parts=await Promise.all(Array.from({length:n*n},(_,k)=>load(photoAddress(level,x*n+k%n,y*n+Math.floor(k/n)))));
  const context=board(size);
  parts.forEach((part,k)=>{context.drawImage(part,k%n*256,Math.floor(k/n)*256,256,256);part.close?.();});
  const {data}=context.getImageData(0,0,size,size);
  return photographOf(tile,squareBounds(x,y,15),data,size);
}
const ramp=(low,high,value)=>Math.max(0,Math.min(1,(value-low)/(high-low)));
const luminance=c=>.2126*c[0]+.7152*c[1]+.0722*c[2];
export const CANOPY=256;
// Where crowns of trees cover the ground of a tile, 0..255 on a grid from its north-west corner: they lie over whatever
// is painted there. Null where there are hardly any.
function canopyOf(data,size){
  const n=CANOPY,step=size/n,raw=new Float32Array(n*n),out=new Uint8Array(n*n),c=[0,0,0],seen=[0,0,0];
  let any=0;
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    c.fill(0);
    for(let b=0;b<2;b++)for(let a=0;a<2;a++){
      const k=(Math.floor((j+.25+b*.5)*step)*size+Math.floor((i+.25+a*.5)*step))*4;
      for(let q=0;q<3;q++)c[q]+=data[k+q]/1020;
    }
    // Woods are dark and greener than blue. Measured: .065 to .125 of the whole there, .02 to .047 on asphalt and roofs.
    photoTone(c,seen);
    const dark=1-ramp(.27,.37,luminance(seen)),green=ramp(.050,.076,(c[1]-c[2])/(c[0]+c[1]+c[2]+.01));
    raw[j*n+i]=dark*green;
  }
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    let sum=0,count=0;
    for(let b=Math.max(0,j-1);b<=Math.min(n-1,j+1);b++)for(let a=Math.max(0,i-1);a<=Math.min(n-1,i+1);a++){const w=a===i&&b===j?2:1;sum+=raw[b*n+a]*w;count+=w;}
    const share=ramp(.35,.75,sum/count);
    out[j*n+i]=share*255;any+=share;
  }
  return any>40?out:null;
}
// Works whose photograph the map service has painted over in pale greens (concrete of style 3): the same light and dark
// patches again, as the concrete and asphalt of a yard. What is hidden stays hidden.
export const YARD=[[106,106,104],[180,178,172]];
function yardOf(data,size){
  const n=CANOPY,step=size/n,out=new Uint8ClampedArray(n*n*4),c=[0,0,0];
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    const k=(Math.floor((j+.5)*step)*size+Math.floor((i+.5)*step))*4,at=(j*n+i)*4;
    for(let q=0;q<3;q++)c[q]=data[k+q];
    const t=.40+.24*ramp(.24,.88,luminance(unveiled(c)));
    for(let q=0;q<3;q++)out[at+q]=veiled(YARD[0][q]*(1-t)+YARD[1][q]*t,q);
    out[at+3]=255;
  }
  return out;
}
export function photographOf(tile,bounds,data,size){
  const [mx,my]=tile.metres,west=(bounds.west-tile.longitude)*mx,north=(bounds.north-tile.latitude)*my,
    u=size/((bounds.east-bounds.west)*mx),v=size/((bounds.north-bounds.south)*my);
  return {
    canopy:()=>canopyOf(data,size),
    yard:()=>yardOf(data,size),
    // The colour at a place (metres from the tile's middle) into `out`, or false beyond the picture.
    at(x,y,out){
      const i=Math.floor((x-west)*u),j=Math.floor((north-y)*v);
      if(i<0||j<0||i>=size||j>=size)return false;
      const k=(j*size+i)*4;
      out[0]=data[k];out[1]=data[k+1];out[2]=data[k+2];
      return true;
    },
  };
}

// The middle of many readings, without the lines, people and shadows at either end.
function middle(readings,from=.25,to=.75){
  if(readings.length<4)return null;
  readings.sort((a,b)=>luminance(a)-luminance(b));
  const a=Math.floor(readings.length*from),b=Math.max(a+1,Math.ceil(readings.length*to)),sum=[0,0,0];
  for(let i=a;i<b;i++)for(let k=0;k<3;k++)sum[k]+=readings[i][k];
  return sum.map(value=>value/(b-a));
}
const inside=(ring,x,y)=>{
  let odd=false;
  for(let i=0,j=ring.length-2;i<ring.length;j=i,i+=2)
    if((ring[i+1]>y)!==(ring[j+1]>y)&&x<(ring[j]-ring[i])*(y-ring[i+1])/(ring[j+1]-ring[i+1])+ring[i])odd=!odd;
  return odd;
};
const far=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])/255;

// Asphalt as bright as the photograph has it, but always grey: what a tree or its shadow lends it is not its own.
function grey(tone,low=66,high=134){
  if(!tone)return tone;
  const by=Math.max(low,Math.min(high,luminance(unveiled(tone))*255));
  return tone.map((value,k)=>veiled(by*(k?1:.99),k)*.8+value*.2);
}
// Turf that a camera saw as grass is still turf: keep how bright it is there, take the hue of plastic, which the
// seasons leave alone (plantShare in photo_tone.js).
function turf(tone){
  const seen=unveiled(tone);
  if(plantShare(seen)<.1)return tone;
  const by=(luminance(seen)+.02)/.375,goal=[60,110,77].map((value,k)=>veiled(value*by,k));
  return tone.map((value,k)=>Math.max(0,Math.min(255,value*.25+goal[k]*.75)));
}

function field(photo,shape,unit){
  const [cx,cy]=[shape.p[0]*unit,shape.p[1]*unit],turn=turnOf(shape.p[2]),c=Math.cos(turn),s=Math.sin(turn),length=shape.p[3]*unit,width=shape.p[4]*unit;
  const read=(spots)=>{const list=[];for(const [a,b] of spots){const out=[0,0,0],x=a*length,y=b*width;if(photo.at(cx+x*c-y*s,cy+x*s+y*c,out))list.push(out);}return list;};
  const inner=[],rim=[];
  for(let i=0;i<13;i++)for(let j=0;j<9;j++)inner.push([(i/12-.5)*.74,(j/8-.5)*.70]);
  for(let i=0;i<13;i++){rim.push([(i/12-.5)*.96,.475],[(i/12-.5)*.96,-.475],[.48,(i/12-.5)*.94],[-.48,(i/12-.5)*.94]);}
  shape.tone=middle(read(inner),.3,.7);shape.edge=middle(read(rim),.3,.7);
  const sport=shape.p[5]&15,ground=shape.p[5]>>4&3;
  // A mapped rectangle round an oval lawn, or half across a yard: the ground there is the photograph's.
  shape.loose=Boolean(shape.tone&&shape.edge)&&far(shape.tone,shape.edge)>.16;
  if(shape.tone&&ground!==2&&(sport===1||sport===2||sport===10||sport===7))shape.tone=turf(shape.tone);
}
function patch(photo,shape,from=.3,to=.7){
  const list=[],n=15;
  for(let i=0;i<n;i++)for(let j=0;j<n;j++){
    const x=shape.x0+(shape.x1-shape.x0)*(i+.5)/n,y=shape.y0+(shape.y1-shape.y0)*(j+.5)/n,out=[0,0,0];
    if(shape.rings.reduce((odd,ring)=>odd!==inside(ring,x,y),false)&&photo.at(x,y,out))list.push(out);
  }
  shape.tone=middle(list,from,to);
}

// Between the corners of a line a point every few metres, with the direction across it.
function steps(line,most){
  const points=[];
  for(let i=0;i+3<line.length;i+=2){
    const x=line[i],y=line[i+1],dx=line[i+2]-x,dy=line[i+3]-y,d=Math.hypot(dx,dy);
    if(d<.01)continue;
    const n=Math.max(1,Math.ceil(d/most));
    for(let k=0;k<n;k++)points.push([x+dx*k/n,y+dy*k/n,-dy/d,dx/d]);
    if(i+5>=line.length)points.push([x+dx,y+dy,-dy/d,dx/d]);
  }
  for(let i=1;i<points.length-1;i++){
    const nx=points[i][2]+points[i-1][2],ny=points[i][3]+points[i-1][3],d=Math.hypot(nx,ny);
    if(d>.3){points[i][2]=nx/d;points[i][3]=ny/d;}
  }
  return points;
}
const STEP=.8,HALF=9;
// The strip along a line where the picture differs most from both its sides, looked for up to a few metres off it.
export function followPath(photo,line,width,{reach=4.2,most=11}={}){
  const points=steps(line,most),n=points.length;
  if(n<2)return null;
  const m=HALF*2+1,profile=new Float32Array(n*m*3),out=[0,0,0];
  for(let i=0;i<n;i++)for(let j=0;j<m;j++){
    const d=(j-HALF)*STEP;
    if(!photo.at(points[i][0]+points[i][2]*d,points[i][1]+points[i][3]*d,out)){if(j)for(let k=0;k<3;k++)profile[(i*m+j)*3+k]=profile[(i*m+j-1)*3+k];continue;}
    for(let k=0;k<3;k++)profile[(i*m+j)*3+k]=out[k];
  }
  const span=Math.max(0,Math.round(width*.35/STEP)),flank=Math.max(1,Math.round((width*.5+.9)/STEP)),tries=Math.floor(reach/STEP),
    score=new Float32Array(n*(tries*2+1)),centre=[0,0,0],sides=[0,0,0];
  const mean=(i,from,to,into)=>{
    into.fill(0);let count=0;
    for(let j=Math.max(0,from);j<=Math.min(m-1,to);j++){for(let k=0;k<3;k++)into[k]+=profile[(i*m+j)*3+k];count++;}
    for(let k=0;k<3;k++)into[k]/=count||1;
    return count;
  };
  const green=c=>(c[1]-Math.max(c[0],c[2]))/255;
  for(let i=0;i<n;i++)for(let t=-tries;t<=tries;t++){
    const at=HALF+t;let value=0,count=0;
    mean(i,at-span,at+span,centre);
    for(const side of [-1,1]){
      if(!mean(i,side<0?at-flank-1:at+flank,side<0?at-flank:at+flank+1,sides))continue;
      value+=.5*far(centre,sides)+1.6*(green(sides)-green(centre));count++;
    }
    score[i*(tries*2+1)+t+tries]=(count?value/count:0)-.006*Math.abs(t*STEP);
  }
  // Neighbours along the line vote together: a path does not jump from side to side.
  const by=new Float32Array(n),sure=new Float32Array(n),row=tries*2+1;
  for(let i=0;i<n;i++){
    let best=-1,where=0;
    for(let t=0;t<row;t++){
      let sum=0,weight=0;
      for(let k=-5;k<=5;k++){const j=i+k;if(j<0||j>=n)continue;const w=1-Math.abs(k)/6;sum+=score[j*row+t]*w;weight+=w;}
      if(sum/weight>best){best=sum/weight;where=t-tries;}
    }
    by[i]=where*STEP;sure[i]=best;
  }
  const smooth=(list,i,r)=>{let sum=0,count=0;for(let j=Math.max(0,i-r);j<=Math.min(n-1,i+r);j++){sum+=list[j];count++;}return sum/count;};
  const xy=new Float32Array(n*2),rgb=new Float32Array(n*3),trust=new Float32Array(n);
  for(let i=0;i<n;i++){
    const d=smooth(by,i,2),at=Math.round(HALF+d/STEP);
    xy[i*2]=points[i][0]+points[i][2]*d;xy[i*2+1]=points[i][1]+points[i][3]*d;
    mean(i,at-span,at+span,centre);
    rgb.set(centre,i*3);
    trust[i]=Math.max(0,Math.min(1,(sure[i]-.018)/.05));
  }
  // Colour runs softly along the path; what a tree or a shadow hides takes the colour of its sunlit neighbours.
  const soft=new Float32Array(n*3),light=Float32Array.from({length:n},(_,i)=>luminance(rgb.subarray(i*3,i*3+3)));
  for(let i=0;i<n;i++){
    const from=Math.max(0,i-5),to=Math.min(n-1,i+5);
    let weight=0,most=0;
    for(let j=from;j<=to;j++)if(trust[j]>.3)most=Math.max(most,light[j]);
    for(let j=from;j<=to;j++){const w=(.05+trust[j])*Math.exp(Math.min(0,light[j]-most)/16);weight+=w;for(let k=0;k<3;k++)soft[i*3+k]+=rgb[j*3+k]*w;}
    for(let k=0;k<3;k++)soft[i*3+k]/=weight;
  }
  let whole=0;for(const value of trust)whole+=value/n;
  return {xy,rgb:soft,trust,whole};
}

// A running track is one band of one colour all the way round: look for it beside the mapped ring.
function ringBand(photo,shape){
  const line=shape.rings[0],width=shape.p[0]/64,points=steps(line,9),n=points.length;
  if(n<16||width<2)return;
  const STEP_=.8,most=Math.round(14/STEP_),mean=[],spread=[],out=[0,0,0];
  for(let t=-most-4;t<=most+4;t++){
    const sum=[0,0,0],square=[0,0,0];let count=0;
    for(const [x,y,nx,ny] of points){if(!photo.at(x+nx*t*STEP_,y+ny*t*STEP_,out))continue;for(let k=0;k<3;k++){sum[k]+=out[k];square[k]+=out[k]**2;}count++;}
    if(count<12)return;
    mean.push(sum.map(v=>v/count));spread.push(square.reduce((a,v,k)=>a+Math.sqrt(Math.max(0,v/count-(sum[k]/count)**2)),0)/3/255);
  }
  const half=Math.max(1,Math.round(width/2/STEP_)),size=mean.length;let best=-1,where=0;
  const band=(a,b)=>{const c=[0,0,0];let m=0;for(let j=Math.max(0,a);j<=Math.min(size-1,b);j++){for(let k=0;k<3;k++)c[k]+=mean[j][k];m++;}return c.map(v=>v/(m||1));};
  for(let j=half+2;j<size-half-2;j++){
    const own=band(j-half+1,j+half-1),value=Math.min(far(own,band(j-half-3,j-half-1)),far(own,band(j+half+1,j+half+3)))+.35*(own[0]-own[1])/255-1.1*spread[j]-.002*Math.abs(j-size/2);
    if(value>best){best=value;where=j;}
  }
  shape.offset=(where-(size-1)/2)*STEP_;shape.tone=band(where-half+1,where+half-1);shape.faint=best<-.04;
}

// Home plate lies in the corner round which the ground is bare.
function homeCorner(photo,shape,unit){
  const ring=shape.rings[0],n=ring.length>>1,size=shape.p[3]*unit,out=[0,0,0];
  let mx=0,my=0;for(let i=0;i<n;i++){mx+=ring[i*2]/n;my+=ring[i*2+1]/n;}
  const brown=(x,y)=>photo.at(x,y,out)?(out[0]*1.05-out[1]*1.2+25.5)/255:null;
  let best=null,all=0,count=0;
  for(let i=0;i<9;i++)for(let j=0;j<9;j++){const x=shape.x0+(shape.x1-shape.x0)*i/8,y=shape.y0+(shape.y1-shape.y0)*j/8,v=inside(ring,x,y)?brown(x,y):null;if(v!==null){all+=v;count++;}}
  all/=count||1;
  const consider=(x,y,bonus)=>{
    const dx=mx-x,dy=my-y,d=Math.hypot(dx,dy);if(d<size)return;
    const ux=dx/d,uy=dy/d,hx=x+ux*Math.max(3,size*.28),hy=y+uy*Math.max(3,size*.28);let sum=0,m=0;
    for(const [f,s] of [[1.45,0],[1.3,.45],[1.3,-.45],[.95,.8],[.95,-.8],[.1,0],[.7,.72],[.7,-.72]]){const v=brown(hx+(ux*f-uy*s)*size,hy+(uy*f+ux*s)*size);if(v!==null){sum+=v;m++;}}
    if(m<6)return;
    const value=sum/m-all+bonus;
    if(!best||value>best.value)best={value,x:hx,y:hy,turn:Math.atan2(uy,ux)};
  };
  const own=turnOf(shape.p[2]),ox=shape.p[0]*unit,oy=shape.p[1]*unit;
  for(let i=0;i<n;i++)consider(ring[i*2],ring[i*2+1],0);
  consider(ox-Math.cos(own)*size*.28,oy-Math.sin(own)*size*.28,.012);
  if(best)shape.home=best;
  const read=spots=>{const list=[];for(const [f,s] of spots){const c=[0,0,0],a=best?.turn??own,x=best?.x??ox,y=best?.y??oy;if(photo.at(x+(Math.cos(a)*f-Math.sin(a)*s)*size,y+(Math.sin(a)*f+Math.cos(a)*s)*size,c)&&inside(ring,x+(Math.cos(a)*f-Math.sin(a)*s)*size,y+(Math.sin(a)*f+Math.cos(a)*s)*size))list.push(c);}return list;};
  shape.tone=middle(read([[2.2,0],[2.4,.4],[2.4,-.4],[2.0,.8],[2,-.8],[2.8,0],[2.6,.7],[2.6,-.7],[2.2,.2],[2.2,-.2]]));
  shape.edge=middle(read([[1.55,0],[1.45,.4],[1.45,-.4],[1.1,.8],[1.1,-.8],[.05,.1],[.05,-.1],[.8,.8],[.8,-.8]]));
  shape.lawn=middle(read([[.8,.25],[.8,-.25],[.45,.1],[.45,-.1],[1,.15],[1,-.15]]));
}

// A street in the grey it has there, without its cars and lines, and its pavements in theirs. The streets of a tile lie
// in one light: each keeps half of its own difference from the others.
function streets(photo,roads){
  const sum=[0,0,0];
  let weight=0;
  for(const shape of roads){
    const width=shape.p[0]/64,walk=shape.p[3]/64,points=steps(shape.rings[0],9),road=[],sides=[];
    for(const [x,y,nx,ny] of points){
      for(const d of [-.32,-.12,.12,.32]){const c=[0,0,0];if(photo.at(x+nx*d*width,y+ny*d*width,c))road.push(c);}
      if(walk)for(const side of shape.style&4?[-1]:[-1,1]){const c=[0,0,0],d=side*(width/2+walk*.6);if(photo.at(x+nx*d,y+ny*d,c))sides.push(c);}
    }
    shape.tone=grey(middle(road,.2,.5));shape.edge=middle(sides,.45,.75);
    if(shape.tone){const w=points.length*width;weight+=w;for(let k=0;k<3;k++)sum[k]+=shape.tone[k]*w;}
  }
  if(!weight)return;
  for(const shape of roads)shape.tone=shape.tone?shape.tone.map((value,k)=>.5*value+.5*sum[k]/weight):sum.map(value=>value/weight);
}

// Where the photograph of a tile is painted over (concrete of style 3), on the grid of the crowns. Its greens are no
// trees there and its tones no asphalt.
function hiddenOf(tile){
  const list=tile.shapes.filter(shape=>shape.kind===SHAPE.concrete&&shape.style===3);
  if(!list.length)return null;
  const n=CANOPY,squares=2**tile.zoom,[mx,my]=tile.metres,out=new Uint8Array(n*n),
    b=squareBounds(Math.floor((tile.longitude+180)/360*squares),Math.floor((1-Math.asinh(Math.tan(tile.latitude*Math.PI/180))/Math.PI)/2*squares),tile.zoom),
    west=(b.west-tile.longitude)*mx,north=(b.north-tile.latitude)*my,w=(b.east-b.west)*mx/n,h=(b.north-b.south)*my/n;
  for(const {rings} of list)for(let j=0;j<n;j++){
    const y=north-(j+.5)*h,cuts=[];
    for(const ring of rings)for(let i=0,k=ring.length-2;i<ring.length;k=i,i+=2){
      if(ring[k+1]>y!==ring[i+1]>y)cuts.push(ring[k]+(ring[i]-ring[k])*(y-ring[k+1])/(ring[i+1]-ring[k+1]));
    }
    cuts.sort((a,c)=>a-c);
    for(let c=0;c+1<cuts.length;c+=2)for(let i=Math.max(0,Math.ceil((cuts[c]-west)/w-.5));i<n&&west+(i+.5)*w<cuts[c+1];i++)out[j*n+i]=1;
  }
  return {grid:out,has:(x,y)=>{const i=Math.floor((x-west)/w),j=Math.floor((north-y)/h);return i>=0&&j>=0&&i<n&&j<n&&out[j*n+i]===1;}};
}

// Every shape of a tile learns what the photograph shows of it. A coarse photograph is enough for colours; which way a
// path runs only a fine one tells.
export function matchPhotograph(tile,photo,{fine=true}={}){
  ontoSheet(tile.longitude);
  const hidden=hiddenOf(tile),whole=photo;
  if(hidden)photo={...whole,at:(x,y,out)=>!hidden.has(x,y)&&whole.at(x,y,out)};
  streets(photo,tile.shapes.filter(shape=>shape.kind===SHAPE.road));
  for(const shape of tile.shapes)switch(shape.kind){
    case SHAPE.pitch:if(shape.rings.length)homeCorner(photo,shape,tile.unit);else field(photo,shape,tile.unit);break;
    // Between cars the ground of a lot is darker than its mean.
    case SHAPE.asphalt:if(shape.style!==2){patch(photo,shape,.18,.45);shape.tone=grey(shape.tone);}break;
    case SHAPE.paving:case SHAPE.concrete:case SHAPE.turf:case SHAPE.sand:case SHAPE.pool:
      // Concrete of style 2 lies where the photograph itself is painted over.
      if(shape.kind===SHAPE.concrete&&shape.style>=2)break;
      patch(photo,shape);
      if(shape.kind===SHAPE.turf&&shape.tone)shape.tone=turf(shape.tone);
      break;
    case SHAPE.path:
      // The walks joining the modelled approaches postdate the photograph.
      if(shape.style===8)break;
      shape.follow=fine?followPath(photo,shape.rings[0],shape.p[0]/64):null;shape.unseen=!shape.follow;break;
    case SHAPE.track:ringBand(photo,shape);break;
    case SHAPE.rail:{
      const list=[];
      for(const [x,y,nx,ny] of steps(shape.rings[0],6))for(const d of [-2.4,-1.2,0,1.2,2.4]){const c=[0,0,0];if(photo.at(x+nx*d,y+ny*d,c))list.push(c);}
      shape.tone=middle(list,.35,.65);
      break;
    }
    default:
  }
  tile.canopy=photo.canopy?.()??null;
  if(hidden&&tile.canopy)for(let i=0;i<hidden.grid.length;i++)if(hidden.grid[i])tile.canopy[i]=0;
  tile.yard=tile.shapes.some(shape=>shape.kind===SHAPE.concrete&&shape.style===3)?photo.yard?.()??null:null;
  tile.matched=fine?2:1;
}
