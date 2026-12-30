// Heaps of cumulus as a volume: worked out once by letting warm, moist air rise in a computer
// (tools/visual_assets/build_cloud_fields.py), so towers, gaps and dissolving rags are where the air puts them.
//
// A field repeats sideways. Each cell holds how far it lies inside the skin of a cloud (red) and how fresh that
// skin is (green): round and firm where the air still rises, frayed where it sinks and dries. Finer than its
// cells are the knobs carved from noise on the way (HEAP_BODY_GLSL). It feeds the painted sky (sky_dome.js) and
// the low clouds one flies through.

export const CLOUD_FIELD_URL='/visual-assets/environment/sky/';
// Side and height of the volume, how far below the flat floor of the clouds it begins, and the reach of red (m).
export const HEAP_VOLUME=Object.freeze({side:24576,high:3072,low:72,reach:384});
// Small heaps of a fine day, and towers that have grown together. Two of a kind, so that one day is not like the other.
export const CLOUD_FIELDS=Object.freeze({fair:Object.freeze(['fair_a','fair_b']),broken:Object.freeze(['broken_a','broken_b'])});
export function fieldName(share,turn=0){
  const names=share>.24?CLOUD_FIELDS.broken:CLOUD_FIELDS.fair;
  return names[((Math.floor(turn)%names.length)+names.length)%names.length];
}
// The table of light: how much cloud the sun has to pass on its way to a place and how much sky a place sees, by
// layers side by side, each with a rim that carries on round the edge.
export const HEAP_TABLE=Object.freeze({side:128,layers:32,columns:8,tile:130});
// How far the skins move out (m) for a share of the sky under cloud. `rims`: pairs of metres and share.
export function skinShift(rims,share){
  if(!rims?.length)return 0;
  if(share<=rims[0][1])return rims[0][0];
  for(let i=1;i<rims.length;i++)if(rims[i][1]>=share){
    const [m,s]=rims[i-1],[n,e]=rims[i];
    return m+(n-m)*(share-s)/Math.max(1e-6,e-s);
  }
  return rims.at(-1)[0];
}

// ---- one worker, one volume for a drawing context -----------------------------------------------------------
let worker=null,serial=0;
const waiting=new Map(),volumes=new Map(),held=new WeakMap();
function decode(name){
  return new Promise((resolve,reject)=>{
    if(typeof Worker!=='function'){reject(new Error('no worker'));return;}
    if(!worker){
      worker=new Worker(new URL('./cloud_field_worker.js',import.meta.url),{type:'module'});
      worker.onmessage=({data})=>{const w=waiting.get(data.id);waiting.delete(data.id);if(data.error)w?.reject(new Error(data.error));else w?.resolve(data);};
      worker.onerror=()=>{worker?.terminate();worker=null;for(const w of waiting.values())w.reject(new Error('worker failed'));waiting.clear();};
    }
    const id=++serial;waiting.set(id,{resolve,reject});
    worker.postMessage({id,url:CLOUD_FIELD_URL+name+'.bin'});
  });
}
// The bytes are kept for one field: going back to the last weather is common, a third is not.
function read(name){
  if(!volumes.has(name)){
    if(volumes.size>1)volumes.delete(volumes.keys().next().value);
    volumes.set(name,decode(name).catch(error=>{volumes.delete(name);throw error;}));
  }
  return volumes.get(name);
}
// Everybody who draws from a field in the same drawing context shares one texture. `ready` turns true when it is there.
export function holdField(C,scene,name,load=read){
  const {context}=scene;
  if(!held.has(context))held.set(context,new Map());
  const fields=held.get(context);let entry=fields.get(name);
  if(!entry){
    entry={name,users:0,ready:false,gone:false,texture:null,rims:null,tops:0};fields.set(name,entry);
    load(name).then(({n,layers,rims,tops,bytes})=>{
      if(entry.gone)return;
      entry.texture=new C.Texture3D({context,width:n,height:n,depth:layers,flipY:false,
        pixelFormat:C.PixelFormat.RG,pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,source:{width:n,height:n,depth:layers,arrayBufferView:bytes},
        sampler:new C.Sampler({wrapS:C.TextureWrap.REPEAT,wrapT:C.TextureWrap.REPEAT,wrapR:C.TextureWrap.CLAMP_TO_EDGE,
          minificationFilter:C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,magnificationFilter:C.TextureMagnificationFilter.LINEAR})});
      entry.texture.generateMipmap();
      Object.assign(entry,{rims,tops,ready:true,cells:{bytes,n,layers}});
      scene.requestRender?.();
    }).catch(()=>{entry.failed=true;});   // the open sky and the haze stand without heaps
  }
  entry.users++;
  return entry;
}
export function dropField(context,entry){
  if(!entry||--entry.users>0)return;
  entry.gone=true;held.get(context)?.delete(entry.name);
  entry.texture?.destroy();entry.texture=entry.cells=null;entry.ready=false;
}

// As in the shader below.
export const heapWeather=(x,y)=>26*(Math.sin(x*1.53398e-4+.7)+Math.sin(y*1.02265e-4+x*.51133e-4+2.1));
// Needs: uniform sampler3D u_cloudDetail; vec2 u_age; vec4 u_grain (y: size of the knobs).
export const HEAP_BODY_GLSL=`
uniform sampler3D u_heapField;
const float HEAP_SIDE=${HEAP_VOLUME.side}.;
const float HEAP_HIGH=${HEAP_VOLUME.high}.;
const float HEAP_LOW=${HEAP_VOLUME.low}.;
const float HEAP_REACH=${HEAP_VOLUME.reach}.;
// The broad weather lets heaps crowd here and thin out there, so that the field is not seen to repeat (m of skin).
float heapWeather(vec2 at){return 26.*(sin(at.x*1.53398e-4+.7)+sin(at.y*1.02265e-4+at.x*.51133e-4+2.1));}
// at: east, north, height (m), z: height above the floor of the clouds, shift: how far the skins move out (m).
// How far inside the skin (m), how fresh it is.
vec2 heapBody(vec3 at,float z,float shift,float level){
  // Broad patches of rising air leave towers. Between them the older tops spread
  // downwind. The warp repeats on the volume boundary, including the sunlight table.
  vec2 p=at.xy*(6.2831853/HEAP_SIDE);
  float lift=sin(3.*p.x+2.*p.y+.7)*.53+sin(5.*p.y-p.x)*.32+sin(7.*p.x-4.*p.y)*.15;
  float spread=1.-smoothstep(-.68,.70,lift);
  float height=mix(1.,.36,spread);
  float up=(z-24.*lift)/height;
  vec2 shear=vec2(.87,.32)*max(0.,up)*(.08+.57*spread);
  vec2 f=textureLod(u_heapField,vec3((at.xy-shear)/HEAP_SIDE,(up+HEAP_LOW)/HEAP_HIGH),level).rg;
  float body=(f.x*2.-1.)*HEAP_REACH+shift;
  return vec2(body*mix(.86,1.,height),f.y*(1.-.7*spread));
}
// The skin with its knobs. crease: what the noise was, for the light in the folds.
float heapSkin(vec3 at,float z,vec2 body,float grain,bool close,out float crease){
  float fresh=smoothstep(.15,.75,body.y);
  vec3 a=textureLod(u_cloudDetail,(at+vec3(0.,0.,u_age.y))/768.,max(0.,log2(grain/24.))).rgb;
  float knobs=(a.r-.52)*98.+(a.g-.52)*53.,shreds=(a.r-.6)*158.+(a.g-.52)*64.;
  // Erode the rim into wisps, retaining the dense, recessed interior.
  shreds+=32.*(a.b-.5)-12.*smoothstep(40.,230.,z);
  crease=a.r*.6+a.g*.4;
  if(close){
    vec3 b=textureLod(u_cloudDetail,(at.yzx+vec3(u_age.y,0.,0.))/171.+a*.13,max(0.,log2(grain/5.4))).rgb;
    knobs+=(b.r-.52)*36.+(b.g-.52)*17.+(b.b-.5)*9.;shreds+=(b.r-.52)*42.+(b.g-.52)*20.;
    crease=crease*.6+(b.r*.6+b.g*.4)*.4;
  }
  // The floor is where the air first condenses: level, hardly knobbed, a little ragged.
  return body.x+mix(shreds,knobs,fresh)*u_grain.y*mix(.45,1.,smoothstep(-30.,170.,z));
}
// Droplets (1/m) so far inside the skin: a fresh one is firm at once, an old one begins as a veil.
float heapDroplets(float s,float fresh,float z){
  float core=smoothstep(.10,.76,fresh);
  return u_grain.x*mix(.34,1.16,core)*smoothstep(0.,mix(180.,38.,core),s)*mix(.52,1.12,smoothstep(0.,700.,z));
}
`;
