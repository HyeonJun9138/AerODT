// The map of open water (tools/visual_assets/build_water_map.py) and how a square of it is laid out
// for the picture. Pure: the worker calls it, and so do the tests.
//
// A texel of a square holds
//   red    how far the nearest bank is, 128 at the shoreline, more in the water, an eighth of a cell a step
//   green, blue  the way the water runs, east and north, 128 at rest. Water that breaks over a weir
//          is laid as a current stronger than any that runs
//   alpha  how high the water stands, in half metres above WATER_BASE_M; 0 where that is not known
export const WATER_BASE_M=10,WATER_LEVEL_M=.5;
export const WATER_REACH_CELLS=16;       // how far from a bank its distance is told
const WEIR_UP_M=7,WEIR_DOWN_M=60,WEIR_FADE_M=13;  // water breaks from just above a weir and calms down below it
// A bridge that is in the photograph alone is left out of the water. Its edge is no shore: the bank's
// distance grows faster there, and with it whatever a shore has beside it takes less room.
const DECK_STEEP=4;

async function inflate(bytes){
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
export async function readWaterMap(buffer){
  const info=new DataView(buffer);
  if(buffer.byteLength<64||info.getUint32(0)!==0x57545231||info.getUint32(60,true)!==buffer.byteLength-64)
    throw Error('Not a water map');
  const u16=at=>info.getUint16(at,true),u32=at=>info.getUint32(at,true),f32=at=>info.getFloat32(at,true);
  const columns=u16(4),rows=u16(6),cell=f32(24),west=f32(28),south=f32(32),base=f32(36),step=f32(40);
  const ringCount=u32(44),ringBytes=u32(48),weirCount=u16(52),deckCount=u16(54),lineBytes=u32(56);
  const raw=await inflate(new Uint8Array(buffer,64));
  const cells=columns*rows,bits=Math.ceil(cells/8);
  if(raw.length!==ringBytes+bits+3*cells+lineBytes)throw Error('Incomplete water map');
  let at=0;
  const number=()=>{                    // small steps either way take one byte
    let value=0,scale=1,byte;
    do{byte=raw[at++];value+=(byte&127)*scale;scale*=128;}while(byte>127);
    return value%2?-(value+1)/2:value/2;
  };
  const lines=(count,end,closed,broad)=>{
    const result=[];
    let x=0,y=0;
    for(let i=0;i<count;i++){
      const half=broad?number()*.5:0,n=number();
      if(!(n>1)||at>=end)throw Error('Broken shoreline');
      const points=new Float32Array(2*n+(closed?2:0));
      let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
      if(!closed)x=y=0;
      for(let k=0;k<n;k++){
        x+=number();y+=number();
        const px=west+x*.5,py=south+y*.5;
        points[2*k]=px;points[2*k+1]=py;
        x0=Math.min(x0,px);x1=Math.max(x1,px);y0=Math.min(y0,py);y1=Math.max(y1,py);
      }
      if(closed){points[2*n]=points[0];points[2*n+1]=points[1];}
      result.push({points,x0,y0,x1,y1,half});
    }
    return result;
  };
  const rings=lines(ringCount,ringBytes,true);
  if(at!==ringBytes)throw Error('Broken shoreline');
  const known=new Uint8Array(cells),planes=[0,1,2].map(()=>new Float32Array(cells));
  for(let k=0;k<cells;k++)known[k]=raw[at+(k>>3)]>>(7-(k&7))&1;
  at+=bits;
  for(let p=0;p<3;p++)for(let r=0,k=0;r<rows;r++){
    let value=0;
    for(let c=0;c<columns;c++,k++){
      // One byte of difference: a level counts up to 255 and turns over, a current goes both ways.
      value=p?value+(raw[at++]<<24>>24):value+raw[at++]&255;
      planes[p][k]=p?value/40:base+step*value;
    }
  }
  const weirs=lines(weirCount,raw.length,false),decks=lines(deckCount,raw.length,false,true);
  if(at!==raw.length)throw Error('Broken shoreline');
  spread(columns,rows,known,planes);
  return {longitude:info.getFloat64(8,true),latitude:info.getFloat64(16,true),columns,rows,cell,west,south,
    rings,weirs,decks,known,level:planes[0],east:planes[1],north:planes[2]};
}
// What a cell of water says holds a little way inland too: a texel beside a bank is read together
// with its neighbours on land.
function spread(columns,rows,known,planes){
  for(let turn=0;turn<3;turn++){
    const found=[];
    for(let r=0;r<rows;r++)for(let c=0;c<columns;c++){
      const k=r*columns+c;
      if(known[k])continue;
      let n=0;const sum=[0,0,0];
      for(let j=Math.max(0,r-1);j<=Math.min(rows-1,r+1);j++)for(let i=Math.max(0,c-1);i<=Math.min(columns-1,c+1);i++){
        const o=j*columns+i;
        if(!known[o])continue;
        n++;for(let p=0;p<3;p++)sum[p]+=planes[p][o];
      }
      if(n)found.push(k,sum[0]/n,sum[1]/n,sum[2]/n);
    }
    for(let i=0;i<found.length;i+=4){
      known[found[i]]=1;
      for(let p=0;p<3;p++)planes[p][found[i]]=found[i+1+p];
    }
  }
}

// `size` texels a side, `cell` metres each, the first one's south-west corner at west, south.
// Null when no bank and no water comes near: such a square needs no picture.
export function layWater(map,{west,south,cell,size}){
  const reach=WATER_REACH_CELLS*cell,side=size*cell,east=west+side,north=south+side;
  const near=map.rings.filter(r=>r.x1>west-reach&&r.x0<east+reach&&r.y1>south-reach&&r.y0<north+reach);
  if(!near.length)return null;
  const best=new Float32Array(size*size).fill(reach*reach),turns=new Uint8Array((size+1)*size);
  // Steps finer than a cell can show are passed over: a coarse square holds many kilometres of bank.
  const least=(cell*.4)**2;
  let touched=false;
  for(const {points} of near){
    let x0=points[0],y0=points[1];
    for(let k=2;k<points.length;k+=2){
      const x1=points[k],y1=points[k+1],dx=x1-x0,dy=y1-y0,square=dx*dx+dy*dy;
      if(square<least&&k<points.length-2)continue;
      const ax=x0,ay=y0;
      x0=x1;y0=y1;
      if(Math.max(ay,y1)<south-reach||Math.min(ay,y1)>north+reach||Math.min(ax,x1)>east+reach)continue;
      if(ay!==y1){
        // Every row the bank crosses changes between land and water there.
        const low=Math.max(0,Math.ceil((Math.min(ay,y1)-south)/cell-.5)),high=Math.min(size,Math.ceil((Math.max(ay,y1)-south)/cell-.5));
        for(let r=low;r<high;r++){
          const x=ax+(south+(r+.5)*cell-ay)*dx/dy;
          const c=Math.max(0,Math.ceil((x-west)/cell-.5));
          if(c<=size)turns[r*(size+1)+c]^=1;
        }
      }
      if(Math.max(ax,x1)<west-reach||!square)continue;
      const c0=Math.max(0,Math.floor((Math.min(ax,x1)-reach-west)/cell)),c1=Math.min(size-1,Math.floor((Math.max(ax,x1)+reach-west)/cell));
      const r0=Math.max(0,Math.floor((Math.min(ay,y1)-reach-south)/cell)),r1=Math.min(size-1,Math.floor((Math.max(ay,y1)+reach-south)/cell));
      if(c0>c1||r0>r1)continue;
      touched=true;
      for(let r=r0;r<=r1;r++){
        const v=south+(r+.5)*cell-ay;
        for(let c=c0,o=r*size+c0;c<=c1;c++,o++){
          const u=west+(c+.5)*cell-ax,t=Math.max(0,Math.min(1,(u*dx+v*dy)/square));
          const a=u-t*dx,b=v-t*dy,d=a*a+b*b;
          if(d<best[o])best[o]=d;
        }
      }
    }
  }
  let any=touched;
  const pixels=new Uint8Array(size*size*4),{columns,rows,known,level,east:flowEast,north:flowNorth}=map;
  for(let r=0,o=0;r<size;r++){
    let wet=0;
    const gy=(south+(r+.5)*cell-map.south)/map.cell-.5,j=Math.floor(gy),fy=gy-j;
    for(let c=0;c<size;c++,o++){
      wet^=turns[r*(size+1)+c];
      if(wet)any=true;
      const metres=Math.sqrt(best[o])*(wet?1:-1),p=o*4;
      pixels[p]=Math.max(0,Math.min(255,Math.round(128+metres*8/cell)));
      pixels[p+1]=pixels[p+2]=128;
      const gx=(west+(c+.5)*cell-map.west)/map.cell-.5,i=Math.floor(gx),fx=gx-i;
      let weight=0,h=0,e=0,n=0;
      for(let q=0;q<4;q++){
        const x=i+(q&1),y=j+(q>>1);
        if(x<0||y<0||x>=columns||y>=rows)continue;
        const k=y*columns+x;
        if(!known[k])continue;
        const w=(q&1?fx:1-fx)*(q>>1?fy:1-fy)+1e-6;
        weight+=w;h+=w*level[k];e+=w*flowEast[k];n+=w*flowNorth[k];
      }
      if(!weight)continue;
      const speed=Math.hypot(e,n)/weight,hold=speed>1.1?1.1/speed:1;
      pixels[p+1]=Math.round(128+63.5*hold*e/weight);
      pixels[p+2]=Math.round(128+63.5*hold*n/weight);
      pixels[p+3]=Math.max(1,Math.min(255,Math.round((h/weight-WATER_BASE_M)/WATER_LEVEL_M)));
    }
  }
  if(!any)return null;
  if(cell<=16)for(const weir of map.weirs)breakOver(weir,pixels,{west,south,cell,size});
  for(const deck of map.decks)leaveOut(deck,pixels,{west,south,cell,size});
  return pixels;
}
function* texelsNear({points,x0,y0,x1,y1},m,{west,south,cell,size}){
  const side=size*cell;
  if(x1<west-m||x0>west+side+m||y1<south-m||y0>south+side+m)return;
  const c0=Math.max(0,Math.floor((x0-m-west)/cell)),c1=Math.min(size-1,Math.floor((x1+m-west)/cell));
  const r0=Math.max(0,Math.floor((y0-m-south)/cell)),r1=Math.min(size-1,Math.floor((y1+m-south)/cell));
  for(let r=r0;r<=r1;r++)for(let c=c0;c<=c1;c++){
    const x=west+(c+.5)*cell,y=south+(r+.5)*cell,near={o:4*(r*size+c),least:Infinity,a:0,b:0};
    for(let k=2;k<points.length;k+=2){
      const ax=points[k-2],ay=points[k-1],dx=points[k]-ax,dy=points[k+1]-ay,square=dx*dx+dy*dy;
      if(!square)continue;
      const t=Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/square)),a=x-ax-t*dx,b=y-ay-t*dy,d=Math.hypot(a,b);
      if(d<near.least)Object.assign(near,{least:d,a,b});
    }
    yield near;
  }
}
function leaveOut(deck,pixels,square){
  const {cell}=square;
  if(deck.half<cell*.22)return;
  const half=Math.max(deck.half,cell*.6);      // narrower, it would fall between two rows of texels and come out dotted
  for(const {o,least} of texelsNear(deck,half+WATER_REACH_CELLS*cell/DECK_STEEP,square))
    pixels[o]=Math.min(pixels[o],Math.max(0,Math.round(128+(least-half)*DECK_STEEP*8/cell)));
}
// White water from a weir down. Which side is down is told by the current already laid there.
function breakOver(weir,pixels,square){
  for(const {o:p,least,a,b} of texelsNear(weir,WEIR_DOWN_M+square.cell,square)){
    const e=(pixels[p+1]-128)/127,n=(pixels[p+2]-128)/127,speed=Math.hypot(e,n);
    if(speed<.04)continue;
    const below=a*e+b*n,far=below>=0?WEIR_DOWN_M:WEIR_UP_M;
    if(least>=far)continue;
    const white=below>=0?Math.exp(-least/WEIR_FADE_M)*(1-(least/far)**4):1-least/far;
    const strong=Math.max(speed,.6*Math.min(1,9*white)+.4*white)/speed;
    pixels[p+1]=Math.round(128+127*e*strong);pixels[p+2]=Math.round(128+127*n*strong);
  }
}
