// What grows where, read from the aerial photograph: woods and single trees, green lawn, dry grass and
// bare soil, and nothing (roofs, roads, water). A very small network looks at the balanced colour of a
// place and at how rough and how dark its surroundings are (woods are dark and rough at a few metres,
// lawns brighter and smooth, painted roofs teal). Its numbers were fitted offline to places round the Han
// that were outlined by hand, together with the crowns of the earlier survey of eleven places.
//
// Pure functions over pixels: the worker of the groves uses them, and tests can. The same photograph
// always gives the same answer. Presentation only: nothing here is a measurement.
import {photoTone} from './photo_tone.js';

export const COVER_CELL_M=1.9;            // what one pixel of the photograph's level 16 covers round Seoul
const NET={
  hidden:[[-.266,-.130,.365,-.222,-.055,-.489,.792,.023,-2.017,.178,.052,.100,1.755],
    [.300,.567,2.921,.372,.089,.405,-.088,-.784,.041,-1.509,.518,-.092,.255],
    [.117,-.012,-.788,.092,.133,1.152,.664,.935,.201,-1.843,.095,.070,-.476],
    [.273,.656,-.075,.289,.158,.092,.129,-.055,.449,1.261,.827,-.204,-1.332],
    [-.281,-.015,1.770,-.485,-.322,-.488,-.227,1.004,-.855,-1.674,.139,.307,1.891],
    [.380,-.523,-2.072,.349,.066,-.827,.028,.098,.167,-.360,-.013,-.257,.280],
    [.177,.184,-.109,.158,.178,-.249,-.038,-.898,.616,-.463,.004,-.137,.066],
    [-.281,.092,.561,-.466,-.096,-.334,.090,-2.081,.722,-.463,-.102,-.008,1.123],
    [-.277,-.243,-.840,-.334,-.029,-.690,-2.717,.604,.056,.095,-.049,.080,1.654],
    [-.584,.169,1.190,-.344,-.097,.177,-.594,.706,-.672,-.067,.108,-.414,1.852],
    [.172,-.604,-.694,.170,-.188,.257,.806,-.065,-.216,1.510,-.130,.091,.439],
    [-.398,-1.372,.201,-.395,-.229,.087,-.840,-1.731,-.474,1.077,-1.059,.231,.188],
    [.395,-.011,-.414,.308,.331,-.940,.253,.033,.637,-3.048,-.032,-.451,.230]],
  out:[[1.957,.278,-.809,.285,1.638,1.054,-.863,-1.777,-.653,.377,.904,.723,-1.973,-.246],
    [-3.007,1.073,2.347,-1.222,.969,-.326,-.275,-.819,2.528,1.157,-.644,.835,-1.375,.404],
    [.721,1.492,-.905,-.615,-2.906,-2.111,.693,.558,-2.485,.151,-1.438,-2.408,.959,.299],
    [.116,-2.733,-.706,1.596,.015,.734,.224,1.724,.436,-2.232,1.030,.906,2.196,-.103]],
};
const HIDDEN=Float32Array.from(NET.hidden.flat()),OUT=Float32Array.from(NET.out.flat());
const FEATURES=12,UNITS=NET.hidden.length;

// Mean over a square of (2r+1) cells, the edge repeated outwards. Its cost does not depend on r.
export function boxMean(source,width,height,r,out=new Float32Array(source.length)){
  const middle=new Float32Array(source.length),share=1/(2*r+1);
  for(let y=0;y<height;y++){
    const row=y*width,last=row+width-1;let sum=source[row]*(r+1);
    for(let k=1;k<=r;k++)sum+=source[Math.min(last,row+k)];
    for(let x=0;x<width;x++){
      middle[row+x]=sum*share;
      sum+=source[Math.min(last,row+x+r+1)]-source[Math.max(row,row+x-r)];
    }
  }
  const sums=new Float32Array(width),bottom=(height-1)*width;
  for(let x=0;x<width;x++){
    sums[x]=middle[x]*(r+1);
    for(let k=1;k<=r;k++)sums[x]+=middle[Math.min(bottom,k*width)+x];
  }
  for(let y=0;y<height;y++){
    const row=y*width,next=Math.min(height-1,y+r+1)*width,gone=Math.max(0,y-r)*width;
    for(let x=0;x<width;x++){out[row+x]=sums[x]*share;sums[x]+=middle[next+x]-middle[gone+x];}
  }
  return out;
}
const reach=(metres,cell,least)=>Math.max((least-1)/2,Math.round((metres/cell-1)/2));

// The balanced photograph as three planes and its brightness.
function planes(rgba,count){
  const table=new Float32Array(768),one=[0,0,0];
  for(let v=0;v<256;v++){
    photoTone([v/255,v/255,v/255],one);
    table[v]=one[0];table[256+v]=one[1];table[512+v]=one[2];
  }
  const r=new Float32Array(count),g=new Float32Array(count),b=new Float32Array(count),l=new Float32Array(count);
  for(let i=0,k=0;i<count;i++,k+=4){
    r[i]=table[rgba[k]];g[i]=table[256+rgba[k+1]];b[i]=table[512+rgba[k+2]];
    l[i]=.2126*r[i]+.7152*g[i]+.0722*b[i];
  }
  return {r,g,b,l};
}

// Shares 0..255 of what covers each pixel, and what the plants need to know besides: brightness, how far
// the colour leans to blue-green (pines), and open water. `metres` is the width of one pixel.
export function readCover(rgba,width,height,metres){
  const n=width*height,mean=(a,r,out)=>boxMean(a,width,height,r,out),p=planes(rgba,n);
  const r5=reach(5,metres,3),r3=reach(3,metres,3),r9=reach(9,metres,3),r15=reach(15,metres,5),r21=reach(21,metres,7);
  // The colour of a JPEG photograph is good to about five metres, its brightness to one.
  const R=mean(p.r,r5),G=mean(p.g,r5),B=mean(p.b,r5),R1=mean(p.r,1),G1=mean(p.g,1),B1=mean(p.b,1);
  const green=new Float32Array(n),warm=new Float32Array(n),level=new Float32Array(n),near=new Float32Array(n);
  const green1=new Float32Array(n),square=new Float32Array(n),fine=new Float32Array(n);
  mean(p.l,r3,near);
  for(let i=0;i<n;i++){
    const l=level[i]=.2126*R[i]+.7152*G[i]+.0722*B[i],l1=.2126*R1[i]+.7152*G1[i]+.0722*B1[i];
    green[i]=(G[i]-Math.max(R[i],B[i]))/(l+.05);warm[i]=(R[i]-B[i])/(l+.05);
    green1[i]=(G1[i]-Math.max(R1[i],B1[i]))/(l1+.05);
    square[i]=p.l[i]*p.l[i];fine[i]=(p.l[i]-near[i])**2;
  }
  const mu=mean(p.l,r9),q=mean(square,r9),f=mean(fine,r9),rough=new Float32Array(n);
  for(let i=0;i<n;i++)rough[i]=Math.sqrt(Math.max(0,q[i]-mu[i]*mu[i]))/(mu[i]+.05);
  const green15=mean(green,r15),level15=mean(level,r15),rough21=mean(rough,r21);
  const tree=new Uint8Array(n),lawn=new Uint8Array(n),dry=new Uint8Array(n),light=new Uint8Array(n),lean=new Uint8Array(n);
  const wet=new Float32Array(n),x=new Float32Array(FEATURES),h=new Float32Array(UNITS),z=[0,0,0,0];
  for(let i=0;i<n;i++){
    x[0]=level[i]*2;x[1]=green[i]*4;x[2]=warm[i]*2;x[3]=near[i]*2;x[4]=p.l[i]*2;x[5]=rough[i]*3;
    x[6]=Math.sqrt(Math.max(0,f[i]))/(mu[i]+.05)*6;x[7]=green15[i]*4;x[8]=level15[i]*2;x[9]=rough21[i]*3;
    x[10]=green1[i]*4;x[11]=p.l[i]/(mu[i]+.05)-1;
    for(let j=0,k=0;j<UNITS;j++){
      let sum=0;for(let c=0;c<FEATURES;c++)sum+=HIDDEN[k++]*x[c];
      sum+=HIDDEN[k++];h[j]=sum>0?sum:0;
    }
    let most=-Infinity;
    for(let c=0,k=0;c<4;c++){
      let sum=0;for(let j=0;j<UNITS;j++)sum+=OUT[k++]*h[j];
      z[c]=sum+OUT[k++];if(z[c]>most)most=z[c];
    }
    let all=0;for(let c=0;c<4;c++)all+=z[c]=Math.exp(z[c]-most);
    tree[i]=Math.round(255*z[0]/all);lawn[i]=Math.round(255*z[1]/all);dry[i]=Math.round(255*z[2]/all);
    light[i]=Math.max(0,Math.min(255,Math.round(near[i]*255)));
    // 128 is a leaf green; a pine or a deep shade is colder, a young or dry leaf warmer.
    lean[i]=Math.max(0,Math.min(255,Math.round(128+warm[i]*160)));
    wet[i]=z[3]/all>.5&&level[i]<.21&&rough21[i]<.24&&warm[i]<.09?1:0;
  }
  // A stream between its trees takes on some of their green, but it lies still: dark, even and more blue than any leaf.
  const step=(from,to,v)=>{const t=Math.min(1,Math.max(0,(v-from)/(to-from)));return t*t*(3-2*t);};
  const m9=mean(p.l,reach(9,metres,5)),q9=mean(square,reach(9,metres,5)),even=new Float32Array(n);
  for(let i=0;i<n;i++){
    const l=.2126*R1[i]+.7152*G1[i]+.0722*B1[i];
    if(l>.27)continue;
    // Ripples are uneven too, and then the blue alone has to tell.
    const uneven=Math.sqrt(Math.max(0,q9[i]-m9[i]*m9[i]))/(m9[i]+.05),blue=(G1[i]-B1[i])/(l+.05),more=.05*step(.075,.02,blue);
    even[i]=step(.27,.22,l)*step(.072+more,.046+more,uneven)*step(.10,.055,blue);
  }
  const still=mean(even,reach(13,metres,5)),lake=mean(still,reach(33,metres,9));
  // Water is dark and even over a wide place; the shade of a building is not wide.
  const wide=mean(wet,reach(44,metres,9)),water=new Uint8Array(n);
  for(let i=0;i<n;i++){
    water[i]=wide[i]>.62&&(wet[i]||wide[i]>.86)||still[i]>.6&&lake[i]>.42?255:0;
    const land=1-step(.30,.62,still[i]);
    if(land<1){tree[i]=Math.round(tree[i]*land);lawn[i]=Math.round(lawn[i]*land);}
  }
  return {width,height,metres,tree,lawn,dry,light,lean,water};
}

// What the shape of the ground adds to the photograph. `ground(u,v)` is the height at a share of the picture.
// A river is level to the millimetre in the program's terrain, land never is over fifty metres: where the photograph
// shows water near by, that is water too, whatever a bridge and its shade look like there.
// What is steep round Seoul and Ulsan is a wood, also where it lies in deep shade or has not its leaves yet. Bare rock
// is light there, and houses on a slope are light and restless. Adds `sure`, how certain that is.
export function readRelief(cover,ground){
  const {width:w,height:h,metres,light,tree,lawn,dry,water}=cover,STEP=8,a=w/STEP,b=h/STEP,n=w*h;
  const sure=cover.sure=new Uint8Array(n),high=new Float32Array((a+1)*(b+1)),steep=new Float32Array(a*b);
  for(let j=0;j<=b;j++)for(let i=0;i<=a;i++)high[j*(a+1)+i]=ground(i/a,j/b);
  let wide=null,surface=null;
  const drown=k=>{water[k]=255;tree[k]=lawn[k]=dry[k]=0;};
  for(let j=0;j<b;j++)for(let i=0;i<a;i++){
    let low=Infinity,top=-Infinity;
    for(let y=Math.max(0,j-1);y<=Math.min(b,j+2);y++)for(let x=Math.max(0,i-1);x<=Math.min(a,i+2);x++){
      const v=high[y*(a+1)+x];if(v<low)low=v;if(v>top)top=v;
    }
    if(!(top-low<.03))continue;
    wide??=boxMean(Float32Array.from(water,v=>v/255),w,h,reach(99,metres,9));
    if(wide[(j*STEP+4)*w+i*STEP+4]<.15)continue;
    for(let y=j*STEP;y<(j+1)*STEP;y++)for(let k=y*w+i*STEP,end=k+STEP;k<end;k++)drown(k);
    (surface??=new Float32Array(a*b).fill(NaN))[j*a+i]=low;
  }
  // Its bank begins inside the river, some twenty metres from what the photograph shows as the shore. What rises no
  // higher than a hand above the water beside it is under it (terrain_water.js draws it so).
  if(surface){
    let level=surface;
    for(let turn=0;turn<6;turn++){
      const from=level;level=from.slice();
      for(let j=0,c=0;j<b;j++)for(let i=0;i<a;i++,c++){
        if(from[c]===from[c])continue;
        let sum=0,many=0;
        for(const v of [i?from[c-1]:NaN,i+1<a?from[c+1]:NaN,j?from[c-a]:NaN,j+1<b?from[c+a]:NaN])if(v===v){sum+=v;many++;}
        if(many)level[c]=sum/many;
      }
    }
    for(let j=0,c=0;j<b;j++)for(let i=0;i<a;i++,c++){
      const top=level[c]+.3,k=j*(a+1)+i,nw=high[k],ne=high[k+1],sw=high[k+a+1],se=high[k+a+2];
      if(surface[c]===surface[c]||!(Math.min(nw,ne,sw,se)<top))continue;
      for(let y=0;y<STEP;y++)for(let x=0;x<STEP;x++){
        const u=(x+.5)/STEP,v=(y+.5)/STEP;
        if((nw*(1-u)+ne*u)*(1-v)+(sw*(1-u)+se*u)*v<top)drown((j*STEP+y)*w+i*STEP+x);
      }
    }
  }
  let most=0;
  for(let j=0;j<b;j++)for(let i=0;i<a;i++){
    const k=j*(a+1)+i,nw=high[k],ne=high[k+1],sw=high[k+a+1],se=high[k+a+2];
    const rise=Math.hypot(ne+se-nw-sw,sw+se-nw-ne)/(2*STEP*metres);
    steep[j*a+i]=Number.isFinite(rise)?rise:0;most=Math.max(most,steep[j*a+i]);
  }
  if(most<.13)return cover;
  const slope=boxMean(steep,a,b,1),bright=Float32Array.from(light,v=>v/255),mu=boxMean(bright,w,h,4),q=boxMean(bright.map(v=>v*v),w,h,4);
  const step=(from,to,v)=>{const t=Math.min(1,Math.max(0,(v-from)/(to-from)));return t*t*(3-2*t);};
  for(let j=0,k=0;j<h;j++)for(let i=0;i<w;i++,k++){
    if(mu[k]>.34)continue;
    const x=Math.max(0,Math.min(a-1.001,(i+.5)/STEP-.5)),y=Math.max(0,Math.min(b-1.001,(j+.5)/STEP-.5)),x0=x|0,y0=y|0,p=x-x0,r=y-y0,o=y0*a+x0;
    const up=(slope[o]*(1-p)+slope[o+1]*p)*(1-r)+(slope[o+a]*(1-p)+slope[o+a+1]*p)*r;
    if(up<.12)continue;
    const uneven=Math.sqrt(Math.max(0,q[k]-mu[k]*mu[k]));
    const v=step(.12,.22,up)*(1-step(.25,.34,mu[k]))*(1-step(.05,.085,uneven));
    if(v<=0)continue;
    sure[k]=Math.round(255*v);
    tree[k]=Math.max(tree[k],sure[k]);lawn[k]=Math.round(lawn[k]*(1-v));dry[k]=Math.round(dry[k]*(1-v));if(v>.4)water[k]=0;
  }
  return cover;
}

// Water where the map draws it: `shore` in metres into the water, or null where that is not known.
export function readShore(cover,shore){
  const {tree,lawn,dry,water}=cover;
  if(shore)for(let k=0;k<shore.length;k++)if(shore[k]>-1.5){water[k]=255;tree[k]=lawn[k]=dry[k]=0;}
  return cover;
}

// What single crowns show on the finer pixels: brightness, and how green and how warm two or three metres are.
export function readFine(rgba,width,height){
  const n=width*height,p=planes(rgba,n),mean=a=>boxMean(a,width,height,1);
  const r=mean(p.r),g=mean(p.g),b=mean(p.b),near=new Float32Array(n),green=new Float32Array(n),warm=new Float32Array(n);
  for(let i=0;i<n;i++){
    const l=near[i]=.2126*r[i]+.7152*g[i]+.0722*b[i];
    green[i]=(g[i]-Math.max(r[i],b[i]))/(l+.05);warm[i]=(r[i]-b[i])/(l+.05);
  }
  return {bright:p.l,near,green,warm};
}

// The shares for the ground in a smaller picture of `side` pixels: r woods, g lawn or meadow, b dry grass and soil,
// a known. Each is a mean, so that a path between two lawns stays a path.
export function coverPicture(cover,side=cover.width>>1){
  const {width,tree,lawn,dry}=cover,step=width/side,many=step*step,out=new Uint8Array(side*side*4);
  for(let y=0,k=0;y<side;y++)for(let x=0;x<side;x++,k+=4){
    let t=0,l=0,d=0;
    for(let j=0;j<step;j++)for(let i=(y*step+j)*width+x*step,end=i+step;i<end;i++){t+=tree[i];l+=lawn[i];d+=dry[i];}
    out[k]=Math.round(t/many);out[k+1]=Math.round(l/many);out[k+2]=Math.round(d/many);out[k+3]=255;
  }
  return out;
}
