// The grain clouds are carved from: three tileable pictures of noise, made once in a worker
// (cloud_noise_worker.js) and the same on every machine. Nothing is loaded for them.
//
//   shape   a cube, one repeat about 6 km. r: billows (Perlin noise swollen by cells), g, b, a: round
//           cells at three finer sizes, each already a sum of octaves.
//   detail  a small cube, one repeat some hundred metres: the curls on a cloud's edge. r, g, b as above.
//   map     a sheet, one repeat 61 km, seen from above. g: the closed cells of a cloud deck, b: long fibres
//           for the high ice cloud, a: broad weather that thickens and thins them. r is empty.
//
// g, b and a are ranked, so that the share of the sheet above 1-c is exactly c.
export const CLOUD_NOISE=Object.freeze({shape:96,detail:32,map:512});
// A phone holds a smaller cube: 1 MB instead of 3.5.
export const CLOUD_NOISE_SMALL=Object.freeze({shape:64,detail:32,map:512});
export const CLOUD_FIELD_M=61440;

function hash(x,y,z,seed){
  let h=Math.imul(x+101,374761393)^Math.imul(y+211,668265263)^Math.imul(z+307,1440662683)^Math.imul(seed+401,1274126177);
  h=Math.imul(h^(h>>>15),2246822519);h=Math.imul(h^(h>>>13),3266489917);
  return ((h^(h>>>16))>>>0)/4294967296;
}
const fade=t=>t*t*t*(t*(t*6-15)+10);

// Square of the distance to the nearest of one point a cell: 0 at the point, about 1 far from any.
// Taken from 1 it is a crowd of round heads with sharp creases between them, as a cauliflower has.
function cells(out,size,depth,count,seed,layers=count){
  const px=new Float32Array(count*count*layers),py=new Float32Array(px.length),pz=new Float32Array(px.length);
  for(let z=0,i=0;z<layers;z++)for(let y=0;y<count;y++)for(let x=0;x<count;x++,i++){
    px[i]=hash(x,y,z,seed);py[i]=hash(x,y,z,seed+17);pz[i]=layers>1?hash(x,y,z,seed+31):.5;
  }
  const flat=layers===1;
  for(let k=0,o=0;k<depth;k++){
    const wz=flat?.5:(k+.5)/depth*layers,cz=Math.floor(wz),fz=wz-cz;
    for(let j=0;j<size;j++){
      const wy=(j+.5)/size*count,cy=Math.floor(wy),fy=wy-cy;
      for(let i=0;i<size;i++,o++){
        const wx=(i+.5)/size*count,cx=Math.floor(wx),fx=wx-cx;
        let best=9;
        for(let c=flat?0:-1;c<=(flat?0:1);c++){
          const z=(cz+c+layers)%layers*count*count;
          for(let b=-1;b<=1;b++){
            const y=z+(cy+b+count)%count*count;
            for(let a=-1;a<=1;a++){
              const n=y+(cx+a+count)%count;
              const dx=a+px[n]-fx,dy=b+py[n]-fy,dz=flat?0:c+pz[n]-fz,d=dx*dx+dy*dy+dz*dz;
              if(d<best)best=d;
            }
          }
        }
        out[o]=Math.min(1,best);
      }
    }
  }
  return out;
}
// Perlin noise about 0, one lattice of `count` steps a side.
function ripples(out,size,depth,countX,countY,layers,seed,weight){
  const gx=new Float32Array(countX*countY*layers),gy=new Float32Array(gx.length),gz=new Float32Array(gx.length);
  for(let z=0,i=0;z<layers;z++)for(let y=0;y<countY;y++)for(let x=0;x<countX;x++,i++){
    const a=hash(x,y,z,seed)*Math.PI*2,c=layers>1?hash(x,y,z,seed+53)*2-1:0,s=Math.sqrt(1-c*c);
    gx[i]=Math.cos(a)*s;gy[i]=Math.sin(a)*s;gz[i]=c;
  }
  for(let k=0,o=0;k<depth;k++){
    const wz=layers>1?(k+.5)/depth*layers:0,z0=Math.floor(wz),fz=wz-z0,z1=(z0+1)%layers,w=fade(fz);
    for(let j=0;j<size;j++){
      const wy=(j+.5)/size*countY,y0=Math.floor(wy),fy=wy-y0,y1=(y0+1)%countY,v=fade(fy);
      for(let i=0;i<size;i++,o++){
        const wx=(i+.5)/size*countX,x0=Math.floor(wx),fx=wx-x0,x1=(x0+1)%countX,u=fade(fx);
        const at=(x,y,z,ax,ay,az)=>{const n=(z*countY+y)*countX+x;return gx[n]*ax+gy[n]*ay+gz[n]*az;};
        const near=(at(x0,y0,z0,fx,fy,fz)*(1-u)+at(x1,y0,z0,fx-1,fy,fz)*u)*(1-v)+(at(x0,y1,z0,fx,fy-1,fz)*(1-u)+at(x1,y1,z0,fx-1,fy-1,fz)*u)*v;
        const far=layers>1?(at(x0,y0,z1,fx,fy,fz-1)*(1-u)+at(x1,y0,z1,fx-1,fy,fz-1)*u)*(1-v)+(at(x0,y1,z1,fx,fy-1,fz-1)*(1-u)+at(x1,y1,z1,fx-1,fy-1,fz-1)*u)*v:near;
        out[o]+=weight*(near*(1-w)+far*w);
      }
    }
  }
  return out;
}
const byte=value=>value<=0?0:value>=1?255:Math.round(value*255);
const spread=(value,low,high)=>(value-low)/(high-low);

export function shapeNoise(size=CLOUD_NOISE.shape){
  const total=size**3,perlin=new Float32Array(total),out=new Uint8Array(total*4);
  for(const [count,weight,seed] of [[4,1,3],[8,.5,5],[16,.25,7]])ripples(perlin,size,size,count,count,count,seed,weight);
  const layer=(count,seed)=>cells(new Float32Array(total),size,size,count,seed);
  const c4=layer(4,11),c8=layer(8,13),c16=layer(16,19),c32=layer(Math.min(32,size>>1),23);
  for(let i=0;i<total;i++){
    const a=1-c4[i],b=1-c8[i],c=1-c16[i],d=1-c32[i];
    const round=a*.625+b*.25+c*.125,billow=Math.max(0,Math.min(1,spread(perlin[i],-.75,.75)));
    out[i*4]=byte(spread(round+billow*(1-round),.62,1));
    out[i*4+1]=byte(spread(round,.34,1));
    out[i*4+2]=byte(spread(b*.625+c*.25+d*.125,.34,1));
    out[i*4+3]=byte(spread(c*.68+d*.32,.34,1));
  }
  return out;
}
export function detailNoise(size=CLOUD_NOISE.detail){
  const total=size**3,out=new Uint8Array(total*4);
  const layer=(count,seed)=>cells(new Float32Array(total),size,size,count,seed);
  const a=layer(3,29),b=layer(6,37),c=layer(12,41);
  for(let i=0;i<total;i++){
    const x=1-a[i],y=1-b[i],z=1-c[i];
    out[i*4]=byte(spread(x*.625+y*.25+z*.125,.34,1));
    out[i*4+1]=byte(spread(y*.7+z*.3,.34,1));
    out[i*4+2]=byte(spread(z,.25,1));
    out[i*4+3]=255;
  }
  return out;
}
// Replaces every value by its rank, 0..1.
function ranked(values){
  const order=new Uint32Array(values.length);
  for(let i=0;i<order.length;i++)order[i]=i;
  order.sort((a,b)=>values[a]-values[b]);
  const out=new Float32Array(values.length);
  for(let i=0;i<order.length;i++)out[order[i]]=(i+.5)/order.length;
  return out;
}
export function cloudMap(size=CLOUD_NOISE.map){
  const total=size*size,sheet=()=>new Float32Array(total),out=new Uint8Array(total*4),far=sheet();
  // Closed cells: the pattern of a stratocumulus deck, wide pillows with narrow dark seams.
  const deck=cells(sheet(),size,1,30,97,1),fine=cells(sheet(),size,1,67,101,1);
  for(let i=0;i<total;i++)deck[i]=-deck[i]-.42*fine[i];
  for(const [count,weight,seed] of [[9,.55,103],[20,.45,107],[45,.35,109],[96,.17,113]])ripples(deck,size,1,count,count,1,seed,weight);
  // Fibres: noise drawn out ten times along one axis.
  const fibre=sheet();
  for(const [x,y,weight,seed] of [[2,18,1,127],[4,41,.62,131],[9,88,.4,137],[19,150,.22,139]])ripples(fibre,size,1,x,y,1,seed,weight);
  for(const [count,weight,seed] of [[2,.8,149],[5,.6,151],[11,.3,157]])ripples(far,size,1,count,count,1,seed,weight);
  const decks=ranked(deck),fibres=ranked(fibre),broad=ranked(far);
  for(let i=0;i<total;i++){
    out[i*4+1]=byte(decks[i]);out[i*4+2]=byte(fibres[i]);out[i*4+3]=byte(broad[i]);
  }
  return out;
}
