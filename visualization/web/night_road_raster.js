// NL01 contains estimated luminaires derived from OSM, never live traffic.
// The worker reads compact cell offsets. No feature objects or 3D primitives
// are retained for individual points. Metres are city-local WGS84 east/north.
export function parseLamps(buffer) {
  const d=new DataView(buffer);
  if(buffer.byteLength<36||d.getUint32(0)!==0x4e4c3031)throw new Error('Unknown street light asset');
  const cols=d.getUint32(4,true),rows=d.getUint32(8,true),count=d.getUint32(12,true);
  const longitude=d.getFloat64(16,true),latitude=d.getFloat64(24,true);
  if(!(cols>0&&cols<=20&&rows>0&&rows<=10&&Math.abs(longitude)<=180&&Math.abs(latitude)<=90)||
     32+4*(cols*rows+1+count)!==buffer.byteLength)throw new Error('Invalid street light extent');
  const offsets=new Uint32Array(buffer,32,cols*rows+1);
  if(offsets[0]!==0||offsets[cols*rows]!==count||offsets.some((v,i)=>i&&v<offsets[i-1]))
    throw new Error('Invalid street light index');
  return {longitude,latitude,cols,rows,count,offsets,points:new Uint32Array(buffer,32+offsets.byteLength)};
}

// A single 2048 x 4096 RGBA texture. The bottom 4 x 2 blocks cover the
// region, followed by two rolling 3 x 3 grids. Every moving block has two
// texels of its neighbours on each edge for cross-seam bilinear sampling.
export const STREET_LEVELS={
  city:{scale:40,base:0},
  district:{scale:10,base:1024},
  near:{scale:2,base:2560},
};
export const STREET_INNER=508;
const slot=i=>(i%3+3)%3;
export function streetPatch(level,x,y) {
  const {base,scale}=STREET_LEVELS[level],city=level==='city';
  const origin=i=>scale*(city?i*512:i*STREET_INNER-2);
  return {id:level+'/'+x+'/'+y,level,scale,sx:(city?x+2:slot(x))*512,sy:base+(city?y+1:slot(y))*512,
    west:origin(x),south:origin(y)};
}
export function patchesAround(east,north) {
  const list=[];
  for(let y=-1;y<1;y++)for(let x=-2;x<2;x++)list.push(streetPatch('city',x,y));
  for(const level of ['district','near']){
    const step=STREET_LEVELS[level].scale*STREET_INNER;
    const cx=Math.floor(east/step),cy=Math.floor(north/step);
    for(let y=cy-1;y<=cy+1;y++)for(let x=cx-1;x<=cx+1;x++)list.push(streetPatch(level,x,y));
  }
  return list;
}

// A narrow source, the area it lights and diffuse spill. Broaden with pixel
// size and scale the peak by the inverse area so distant lamps retain energy
// without brightening as a coarser grid takes over. Table in squared pixels.
function kernels(scale,flood=false) {
  const blur=scale*scale*.28;
  // The bright spot under the lamp, the pool it lights, and what walls and air carry on into the dark between two.
  // A high mast on an apron or a playing field has no spot of its own: its light lies wide and even.
  const bands=flood?[[27,.085],[36,.02]]:[[1.4,.72],[6.6,.40],[17,.075]];
  const radius=Math.ceil((flood?78:48)/scale+1),size=radius*radius*8+1;
  const light=new Float32Array(size),spill=new Float32Array(size);
  for(let i=0;i<size;i++)for(const [sigma,peak] of bands){
    const sq=sigma*sigma;
    const width=sq+blur, value=peak*sq/width*Math.exp(-.5*(i/8)*scale*scale/width);
    if(sigma>(flood?30:10))spill[i]=value;
    else light[i]+=value;
  }
  return {light,spill,radius};
}
const masks=new Map();
const lampPower=[.62,.76,.92,1.];
// Bit 7 of a point: the lit front of a shop (build_night_lights.py). Low and close to its wall, in any colour.
export const FRONT=128;
function emit(out,x,y,code,seed,mask,share=1) {
  const {light,spill,radius}=mask,rank=code&3,span=(code&4)!==0;
  const front=(code&FRONT)!==0;
  const power=front?(rank?.95:.42)*(.55+.75*seed):(span?1.08:lampPower[rank])*((code&64)?1.08:1)*(.83+.32*seed)*share;
  // White/amber ratio is constant along a way, with small individual variation. Most streets of the city have been
  // given white lamps by now: two of the eight groups still burn amber.
  const group=(code>>3)&7,cool=front?.35+.65*seed:Math.min(.97,group<2?.05+.14*group+.13*seed:.50+.075*group+.13*seed+(rank===3?.05:0));
  const warm=power*(1-cool),white=power*cool;
  const x0=Math.max(0,Math.ceil(x-radius)),x1=Math.min(511,Math.floor(x+radius));
  const y0=Math.max(0,Math.ceil(y-radius)),y1=Math.min(511,Math.floor(y+radius));
  for(let i=y0;i<=y1;i++){
    const dv=(i-y)*(i-y);
    let p=(i*512+x0)*4;
    for(let j=x0;j<=x1;j++,p+=4){
      const k=Math.round(((j-x)*(j-x)+dv)*8);
      if(k>=light.length)continue;
      const e=light[k];
      out[p]+=warm*e;out[p+1]+=white*e;
      if(span)out[p+2]+=power*e;
      out[p+3]+=power*spill[k];
    }
  }
}
// `others`: a second map in the same frame, painted into the same picture (the lights beside the streets).
export function rasterLamps(map,patch,fixtures=null,others=null) {
  const out=new Float32Array(512*512*4);
  addLamps(out,map,patch,fixtures);
  if(others)addLamps(out,others,patch,fixtures,true);
  // Square-root encoding keeps weak pools in a byte. The shader decodes
  // before combining levels. Alpha holds indirect light, not transparency.
  const pixels=new Uint8Array(out.length);
  for(let i=0;i<out.length;i++)pixels[i]=Math.min(255,Math.round(255*Math.sqrt(out[i])));
  return pixels;
}
function addLamps(out,map,patch,fixtures,beside=false){
  const {west,south,scale}=patch,{points,offsets,cols,rows}=map;
  if(!masks.has(scale))masks.set(scale,[kernels(scale),kernels(scale,true)]);
  const [mask,flood]=masks.get(scale),radius=beside?flood.radius:mask.radius;
  const width=4096,halfX=cols*2048,halfY=rows*2048;
  const minX=west+halfX-scale*radius,minY=south+halfY-scale*radius;
  const endX=minX+scale*(512+2*radius),endY=minY+scale*(512+2*radius);
  for(let row=Math.max(0,Math.floor(minY/width));row<rows&&row*width<endY;row++){
    for(let col=Math.max(0,Math.floor(minX/width));col<cols&&col*width<endX;col++){
      const cell=row*cols+col;
      for(let n=offsets[cell];n<offsets[cell+1];n++){
        const p=points[n],x=(p&4095)+width*col,y=((p>>>12)&4095)+width*row;
        if(x<minX||x>endX||y<minY||y>endY)continue;
        // Draw bridge and motorway lamps from the wider grid, even for a
        // close view. Never duplicate a light in the near grid or seams.
        const kind=(p>>>24)&7,mast=beside&&(kind&3)===3;
        if(fixtures&&!(beside&&(kind&3))&&(p>>>24)<FRONT&&(kind||patch.level==='near')&&patch.level===(kind>=3?'district':'near')){
          const east=x-halfX,north=y-halfY;
          const dx=east-west,dy=north-south;
          if(dx>=2*scale&&dx<510*scale&&dy>=2*scale&&dy<510*scale)
            fixtures.push(east,north,p>>>24);
        }
        // A yard, a car park or a platform has many lamps side by side, each weaker than a street's.
        const seed=((Math.imul(x,19349663)^Math.imul(y,73856093))&1023)/1023;
        emit(out,(x-halfX-west)/scale-.5,(y-halfY-south)/scale-.5,p>>>24,seed,mast?flood:mask,beside&&(kind&3)===1&&(p>>>24)<FRONT?.42:1);
      }
    }
  }
}
