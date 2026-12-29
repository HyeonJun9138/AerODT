// The lamps of a whole country (tools/visual_assets/build_far_lights.py), laid out as pictures for the night atlas: what is
// seen of them from the height of an airliner up to orbit. Pure: the worker calls it, and so do the tests.
//
// A texel holds, as the atlas of the street lamps does, the roots of
//   red, green  light of the warm lamps and of the white ones
//   blue        light that lies on water
//   alpha       the glow the air above carries
// The levels lie over each other, each reaching some three times as far as the one before, so that a street stays a thread
// near by and a town far off is a town and not a shimmer.
export const FAR_PATCH=512;
// Where each stands in the atlas, how many metres a texel has and how far north of the region's middle its own lies. All of
// it is room that nobody needs from high up: the lanes beside the camera (night_road_raster.js: near, and above eleven
// kilometres district) and the patterns of light on the road (road_light_paths.js), one block wide and four high.
export const FAR_LEVELS=Object.freeze({
  front:Object.freeze({metres:40,texels:1536,north:-48200,x:0,y:1024}),
  near:Object.freeze({metres:80,texels:1536,north:0,x:0,y:2560}),
  land:Object.freeze({metres:360,texels:1024,north:0,x:1536,y:1536,stacked:true}),
  wide:Object.freeze({metres:1200,texels:512,north:0,x:1536,y:3584}),
});
// The far towns come first, then the land about, then its streets from the middle out. `front` is for an eye higher still.
export function farPatches(part){
  const list=[],add=(level,...places)=>{
    const {x,y,stacked}=FAR_LEVELS[level];
    for(const [column,row] of places)list.push({level,column,row,x:stacked?x:x+column*FAR_PATCH,y:y+FAR_PATCH*(stacked?row*2+column:row)});
  };
  const middleOut=[[1,1],[1,0],[0,1],[2,1],[1,2],[0,0],[2,0],[0,2],[2,2]];
  if(part==='front')add('front',[1,2],[1,1],[0,2],[2,2],[0,1],[2,1],[1,0],[0,0],[2,0]);
  else{add('wide',[0,0]);add('land',[0,0],[1,0],[0,1],[1,1]);add('near',...middleOut);}
  return list;
}
async function inflate(bytes){
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const HEAD=24,NAMES=Object.keys(FAR_LEVELS);
export async function readFarLights(buffer){
  const info=new DataView(buffer),body=HEAD+12*NAMES.length;
  if(buffer.byteLength<body||info.getUint32(0)!==0x464c3031)throw new Error('Not a map of far lights');
  const coarse=info.getUint32(4,true),raw=await inflate(new Uint8Array(buffer,body)),map={longitude:info.getFloat64(8,true),latitude:info.getFloat64(16,true),coarse};
  let at=0;
  const plane=span=>{const part=raw.subarray(at,at+span*span);at+=span*span;return part;};
  NAMES.forEach((name,k)=>{
    const {texels,metres,north}=FAR_LEVELS[name],o=HEAD+12*k;
    if(info.getUint32(o,true)!==texels||info.getUint32(o+4,true)!==metres||info.getInt32(o+8,true)!==north)throw new Error('Unknown map of far lights');
    map[name]={light:plane(texels),tint:plane(texels/coarse),glow:plane(texels/coarse)};
    if(name==='near')map.near.water=plane(texels);
  });
  if(at!==raw.length)throw new Error('Incomplete map of far lights');
  return map;
}
// A coarse plane between its places, at a texel of the fine one.
function between(plane,span,x,y){
  const px=Math.max(0,Math.min(span-1.001,x)),py=Math.max(0,Math.min(span-1.001,y)),i=Math.floor(px),j=Math.floor(py),u=px-i,v=py-j,o=j*span+i;
  return (plane[o]*(1-u)+plane[o+1]*u)*(1-v)+(plane[o+span]*(1-u)+plane[o+span+1]*u)*v;
}
export function farPatch(map,{level,column,row}){
  const out=new Uint8Array(FAR_PATCH*FAR_PATCH*4),{texels,metres,north}=FAR_LEVELS[level],{light,tint,glow,water}=map[level],small=texels/map.coarse;
  const {near}=FAR_LEVELS,ratio=metres/near.metres,sea=level==='front'?map.near.water:null;
  for(let j=0;j<FAR_PATCH;j++)for(let i=0;i<FAR_PATCH;i++){
    const x=column*FAR_PATCH+i,y=row*FAR_PATCH+j,at=y*texels+x,o=(j*FAR_PATCH+i)*4;
    const cx=(x+.5)/map.coarse-.5,cy=(y+.5)/map.coarse-.5,white=between(tint,small,cx,cy)/255;
    out[o]=light[at]*Math.sqrt(1-white)+.5;
    out[o+1]=light[at]*Math.sqrt(white)+.5;
    out[o+2]=water?water[at]:sea?between(sea,near.texels,(x+.5-texels/2)*ratio+near.texels/2-.5,((y+.5-texels/2)*metres+north)/near.metres+near.texels/2-.5)+.5:0;
    out[o+3]=between(glow,small,cx,cy)+.5;
  }
  return out;
}
