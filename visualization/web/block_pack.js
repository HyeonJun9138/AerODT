// Packs a picture into blocks of four by four pixels (BC3, which the card of every computer reads directly) where the
// page is not held up by it: in the worker that painted the picture. A quarter of the memory on the card, a quarter of the
// bytes to hand over, and the smaller levels are made here as well. texture_squeeze.js has the card do the same to
// pictures that come from files; what a worker paints a hundred times over in a flight is better done beside the page.

// A picture starts at its north-west corner, a texture at the south-west one.
export function upsideDown(pixels,width){
  const rows=pixels.length/width,held=new Uint32Array(width);
  for(let a=0,b=rows-1;a<b;a++,b--){
    held.set(pixels.subarray(a*width,(a+1)*width));
    pixels.copyWithin(a*width,b*width,(b+1)*width);
    pixels.set(held,b*width);
  }
  return pixels;
}
// Half as large, the plain mean of four: what the card's own smaller levels are.
export function halved(from,size){
  const half=size>>1,out=new Uint8Array(half*half*4),row=size*4;
  for(let y=0,o=0;y<half;y++)for(let x=0,i=2*y*row;x<half;x++,i+=8)for(let k=0;k<4;k++)
    out[o++]=from[i+k]+from[i+k+4]+from[i+k+row]+from[i+k+row+4]+2>>2;
  return out;
}

const R=new Float32Array(16),G=new Float32Array(16),B=new Float32Array(16),A=new Float32Array(16),WEIGHT=new Float32Array(16);
const ENDS=new Float32Array(6),BEST=new Float32Array(6);
const five=v=>Math.max(0,Math.min(31,Math.round(v*31/255))),six=v=>Math.max(0,Math.min(63,Math.round(v*63/255)));
let word0=0,word1=0,codes=0;
// The two colours as the card will have them, which pixel takes which of the four between them, and how far off that is.
function fit(ends){
  const r0=five(ends[0]),g0=six(ends[1]),b0=five(ends[2]),r1=five(ends[3]),g1=six(ends[4]),b1=five(ends[5]);
  const a=r0<<11|g0<<5|b0,b=r1<<11|g1<<5|b1,swap=a<b;
  word0=swap?b:a;word1=swap?a:b;codes=0;
  const x0=r0*255/31,y0=g0*255/63,z0=b0*255/31,dx=r1*255/31-x0,dy=g1*255/63-y0,dz=b1*255/31-z0,span=dx*dx+dy*dy+dz*dz;
  let off=0;
  for(let i=15;i>=0;i--){
    const x=R[i]-x0,y=G[i]-y0,z=B[i]-z0;
    let k=0;
    if(span>0){k=Math.round((x*dx+y*dy+z*dz)/span*3);k=k<0?0:k>3?3:k;}
    const t=k/3,ex=x-dx*t,ey=y-dy*t,ez=z-dz*t;off+=WEIGHT[i]*(ex*ex+ey*ey+ez*ez);
    if(swap)k=3-k;
    codes=codes<<2|(k===0?0:k===3?1:k+1);
  }
  if(word0===word1)codes=0;
  return off;
}
// The ends that would suit the pixels best, now that it is known which of the four each takes.
function refine(ends){
  let aa=0,ab=0,bb=0;const x=[0,0,0],y=[0,0,0];
  for(let i=0,c=codes;i<16;i++,c>>>=2){
    const k=c&3,t=k===0?0:k===1?1:(k-1)/3,s=1-t,w=WEIGHT[i];
    aa+=w*s*s;ab+=w*s*t;bb+=w*t*t;
    x[0]+=w*s*R[i];x[1]+=w*s*G[i];x[2]+=w*s*B[i];y[0]+=w*t*R[i];y[1]+=w*t*G[i];y[2]+=w*t*B[i];
  }
  const det=aa*bb-ab*ab;
  if(Math.abs(det)<1e-4)return false;
  for(let k=0;k<3;k++){
    ends[k]=Math.max(0,Math.min(255,(x[k]*bb-y[k]*ab)/det));
    ends[k+3]=Math.max(0,Math.min(255,(y[k]*aa-x[k]*ab)/det));
  }
  return true;
}
// One level. What covers nothing keeps one colour to a block: it is only ever mixed into its neighbours' rims.
export function packLevel(pixels,size){
  const across=Math.max(1,size>>2),out=new Uint8Array(across*across*16),last=size-1;
  let o=0;
  for(let v=0;v<across;v++)for(let u=0;u<across;u++,o+=16){
    let low=255,high=0,r=0,g=0,b=0,sum=0,same=true;
    const first=(v*4*size+u*4)*4,r0=pixels[first],g0=pixels[first+1],b0=pixels[first+2];
    for(let i=0;i<16;i++){
      const x=Math.min(last,u*4+(i&3)),y=Math.min(last,v*4+(i>>2)),at=(y*size+x)*4,a=pixels[at+3];
      R[i]=pixels[at];G[i]=pixels[at+1];B[i]=pixels[at+2];A[i]=a;
      if(R[i]!==r0||G[i]!==g0||B[i]!==b0)same=false;
      if(a<low)low=a;if(a>high)high=a;
      const w=WEIGHT[i]=a/255+.02;
      r+=w*R[i];g+=w*G[i];b+=w*B[i];sum+=w;
    }
    // How much is covered: eight steps between two ends.
    out[o]=high;out[o+1]=low;
    if(high>low)for(let half=0;half<2;half++){
      let bits=0;
      for(let i=7;i>=0;i--){const k=Math.round((high-A[half*8+i])/(high-low)*7);bits=bits*8+(k===0?0:k===7?1:k+1);}
      out[o+2+half*3]=bits&255;out[o+3+half*3]=bits>>>8&255;out[o+4+half*3]=bits>>>16&255;
    }
    r/=sum;g/=sum;b/=sum;
    if(same||high===0){
      const c=five(r)<<11|six(g)<<5|five(b);
      out[o+8]=out[o+10]=c&255;out[o+9]=out[o+11]=c>>8;
      continue;
    }
    let xx=0,yy=0,zz=0,xy=0,yz=0,zx=0;
    for(let i=0;i<16;i++){
      const w=WEIGHT[i],x=R[i]-r,y=G[i]-g,z=B[i]-b;
      xx+=w*x*x;yy+=w*y*y;zz+=w*z*z;xy+=w*x*y;yz+=w*y*z;zx+=w*z*x;
    }
    let ax=xx>=yy&&xx>=zz?1:.4,ay=yy>=xx&&yy>=zz?1:.6,az=zz>xx&&zz>yy?1:.4;
    for(let k=0;k<5;k++){
      const x=xx*ax+xy*ay+zx*az,y=xy*ax+yy*ay+yz*az,z=zx*ax+yz*ay+zz*az,most=Math.max(1e-6,Math.abs(x),Math.abs(y),Math.abs(z));
      ax=x/most;ay=y/most;az=z/most;
    }
    const length=Math.hypot(ax,ay,az)||1;ax/=length;ay/=length;az/=length;
    let from=0,to=0;
    for(let i=0;i<16;i++)if(A[i]>4){const s=(R[i]-r)*ax+(G[i]-g)*ay+(B[i]-b)*az;if(s<from)from=s;if(s>to)to=s;}
    ENDS[0]=r+ax*to;ENDS[1]=g+ay*to;ENDS[2]=b+az*to;ENDS[3]=r+ax*from;ENDS[4]=g+ay*from;ENDS[5]=b+az*from;
    let off=fit(ENDS),w0=word0,w1=word1,c=codes;
    for(let k=0;k<2&&off>24;k++){
      // `codes` belong to the ends as the card has them: the first word is the first end.
      if(!refine(BEST))break;
      const next=fit(BEST);
      if(next>=off)break;
      off=next;w0=word0;w1=word1;c=codes;
    }
    out[o+8]=w0&255;out[o+9]=w0>>8;out[o+10]=w1&255;out[o+11]=w1>>8;
    out[o+12]=c&255;out[o+13]=c>>>8&255;out[o+14]=c>>>16&255;out[o+15]=c>>>24&255;
  }
  return out;
}
// Every level of a square picture whose side is a power of two, the largest first.
export function packPicture(pixels,size){
  const levels=[];
  for(let at=pixels,n=size;;at=halved(at,n),n>>=1){levels.push(packLevel(at,n));if(n===1)return levels;}
}
