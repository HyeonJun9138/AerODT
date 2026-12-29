// Display-only terrain. Use the dashboard's geographic DEM tiles, in their
// native NW-to-SE order. The flight plan keeps its original deck/AGL heights.
import {COVER_GLSL} from './film_cover.js';

const DEG=Math.PI/180;
const RANGE=38000;
const mix=(a,b,t)=>a+(b-a)*t;
const clamp=x=>Math.max(0,Math.min(x,1));
const smooth=x=>clamp(x)**2*(3-2*clamp(x));
const mercator=lat=>(1-Math.asinh(Math.tan(lat))/Math.PI)/2;

export function tileHeight(data,size,u,v){
  if(!data||data.length!==2*size*size)return null;
  const x=clamp(u)*(size-1),y=clamp(v)*(size-1);
  const col=Math.min(size-2,Math.floor(x)),row=Math.min(size-2,Math.floor(y));
  const first=row*size+col;
  const sample=i=>mix(mix(data[i],data[i+1],x-col),mix(data[i+size],data[i+size+1],x-col),y-row);
  const weight=sample(first+size*size),height=sample(first);
  return weight>0&&weight<=1&&Number.isFinite(height)?height:null;
}

async function fetchGrid(meta,source,site,signal,handheld){
  const levels=[],pending=[];
  // An outer tile spans around 16 km near Seoul. Spend the finer samples on
  // the approach, where streets and the bases of buildings are visible.
  for(const [level,side] of [[10,6],[11,6],[12,4],[13,4],[14,4]]){
    if(level<meta.min_level||level>meta.max_level||(handheld&&level===13))continue;
    const scale=2**level/180;
    const left=Math.round((site.longitude+180)*scale)-side/2;
    const top=Math.round((90-site.latitude)*scale)-side/2;
    const tiles=[];
    levels.unshift({left,top,tiles,side,scale});
    for(let index=0;index<side*side;index++){
      const x=left+index%side,y=top+Math.floor(index/side);
      pending.push({url:source+'/'+level+'/'+x+'/'+y+'?v='+encodeURIComponent(meta.version),tiles,index});
    }
  }
  async function worker(){
    while(pending.length&&!signal.aborted){
      const {url,tiles,index}=pending.pop();
      try{
        const response=await fetch(url,{signal});
        if(response.status!==200)continue;
        const buffer=await response.arrayBuffer();
        if(buffer.byteLength===meta.width*meta.height*8)tiles[index]=new Float32Array(buffer);
      }catch{signal.throwIfAborted();} // A coarser tile can still cover this sample.
    }
  }
  await Promise.all(Array.from({length:handheld?3:6},worker));
  signal.throwIfAborted();
  return (lon,lat)=>{
    let height=null,share=0;
    for(const {scale,left,top,tiles,side} of levels){
      const u=(lon+180)*scale-left,v=(90-lat)*scale-top;
      if(u<0||v<0||u>=side||v>=side)continue;
      const x=Math.floor(u),y=Math.floor(v);
      const sample=tileHeight(tiles[y*side+x],meta.width,u-x,v-y);
      if(sample===null)continue;
      // Fade adjacent resolutions into one continuous surface.
      const inside=smooth(Math.min(u,v,side-u,side-v)*3);
      if(height!==null)return mix(sample,height,share);
      if(inside===1)return sample;
      height=sample;share=inside;
    }
    return height;
  };
}

export async function terrainField(site,signal,handheld){
  const [{GroundFrame},{geoidHeight}]=await Promise.all([
    import('/visualization/photo_ground_frame.js'),import('/visualization/local_terrain_provider.js')]);
  const frame=new GroundFrame({origin:site});
  const {latitude:lat,longitude:lon}=site;
  for(const source of ['bare_earth','conditioned','local']){
    const url='/api/visualization/terrain/'+source;
    const meta=await fetch(url,{signal}).then(r=>r.ok?r.json():null).catch(()=>null);
    signal.throwIfAborted();
    if(!meta?.enabled||!meta.bounds.some(([w,s,e,n])=>lon>=w&&lon<=e&&lat>=s&&lat<=n))continue;
    const height=await fetchGrid(meta,url,site,signal,handheld);
    const reference=height(lon,lat);
    if(reference===null)continue;
    const base=reference-(geoidHeight(meta,lon,lat)??0);
    const apron=site.layout?.platform?.corners_m;
    const radius=apron?Math.max(...apron.map(p=>Math.hypot(...p))):0;
    function elevation(east,south){
      const r2=east*east+south*south;
      // The designed structure sits on one level footing. Join it back to
      // the surveyed ground over the next 40 metres.
      if(radius&&r2<=radius*radius)return 0;
      const value=height(lon+east/(frame.eScale*DEG),lat-south/(frame.nScale*DEG));
      if(value===null)return null;
      const relative=value-reference-r2/(2*frame.primeVertical);
      return radius?relative*smooth((Math.sqrt(r2)-radius)/40):relative;
    }
    return {frame,elevation,base,reference,source,credit:meta.credit};
  }
  return null;
}

// One indexed grid with progressively longer edges towards the skyline. The
// imagery follows the surface in Web Mercator, independently of the DEM grid.
export function groundGeometry(T,field,handheld){
  const half=handheld?122:264,side=half*2+1;
  const positions=new Float32Array(side*side*3),uv=new Float32Array(side*side*2);
  const indices=new (side*side>65535?Uint32Array:Uint16Array)((side-1)**2*6);
  const {frame,elevation}=field;
  const axis=Array.from({length:side},(_,i)=>{
    const t=(i-half)/half;
    return RANGE*t*(.12+.88*Math.abs(t));
  });
  const valid=new Uint8Array(side*side);
  let count=0;
  for(let row=0;row<side;row++){
    const south=axis[row],v=mercator(frame.lat-south/frame.nScale)-mercator(frame.lat);
    for(let col=0;col<side;col++){
      const east=axis[col],i=row*side+col;
      const h=elevation(east,south);
      if(h===null)continue;
      valid[i]=1;
      positions[i*3]=east;positions[i*3+1]=h;positions[i*3+2]=south;
      uv[i*2]=east/(frame.eScale*2*Math.PI);uv[i*2+1]=v;
      if(!row||!col||!valid[i-1]||!valid[i-side]||!valid[i-side-1])continue;
      indices[count++]=i-side-1;indices[count++]=i-1;indices[count++]=i;
      indices[count++]=i-side-1;indices[count++]=i;indices[count++]=i-side;
    }
  }
  const g=new T.BufferGeometry();
  g.setAttribute('position',new T.BufferAttribute(positions,3));
  g.setAttribute('uv',new T.BufferAttribute(uv,2));
  g.setIndex(new T.BufferAttribute(indices.subarray(0,count),1));
  g.computeVertexNormals();
  return g;
}

export function groundSurface(T,field,photos,handheld,base=null,river=null){
  const uniforms={tint:{value:new T.Color()},haze:{value:new T.Color()},density:{value:0},lie:{value:[0,0,0,0]},lieLight:{value:new T.Color(1,1,1)},...river?.uniforms};
  // Keep the live maps underneath. The capture can be missing a tile at the
  // edge of coverage and should fall through to the best available source.
  const detail=photos.filter(Boolean).map(({canvas,x,y,zoom,side=4})=>{
    const map=new T.CanvasTexture(canvas);
    map.colorSpace=T.SRGBColorSpace;map.anisotropy=handheld?2:base?16:8;
    return {map,x,y,zoom,side};
  });
  const layers=[...(base?.layers??[]),...detail].sort((a,b)=>a.zoom-b.zoom);
  layers.forEach(({map,x,y,zoom,side},i)=>{
    uniforms['photo'+i]={value:map};
    uniforms['region'+i]={value:new T.Vector3(x/side,y/side,2**zoom/side)};
  });
  const material=new T.ShaderMaterial({
    uniforms,
    vertexShader:`
      varying vec2 coords;
      varying vec3 slope,eye,localPoint;
      void main(){
        coords=uv;slope=normal;localPoint=position;
        vec4 view=modelViewMatrix*vec4(position,1.);
        eye=view.xyz;
        gl_Position=projectionMatrix*view;
      }`,
    fragmentShader:`
      uniform vec3 tint,haze;
      uniform float density;
      varying vec2 coords;
      varying vec3 slope,eye,localPoint;
      ${layers.map((_,i)=>'uniform sampler2D photo'+i+'; uniform vec3 region'+i+';').join('\n')}
      ${COVER_GLSL}
      ${river?.glsl??''}
      vec3 overlay(vec3 base,sampler2D image,vec3 region){
        vec2 st=region.xy+coords*region.z;
        vec2 edge=min(st,1.-st);
        float weight=smoothstep(.004,.105,min(edge.x,edge.y));
        vec4 texel=texture2D(image,vec2(st.x,1.-st.y),${base?'-0.4':'0.0'});
        return mix(base,texel.rgb,weight*texel.a);
      }
      void main(){
        vec3 colour=vec3(.108,.155,.126);
        ${layers.map((_,i)=>'colour=overlay(colour,photo'+i+',region'+i+');').join('\n')}
        float metres=length(eye);
        vec3 n=normalize(slope);
        float light=clamp(1.+dot(n.xz,vec2(-.64,-.49)),.52,1.36);
        float opticalDepth=metres*density;
        float air=max(1.-exp(-opticalDepth*(opticalDepth+.46)),smoothstep(28000.,36000.,metres));
        if(lie.x+lie.y>0.){
          float film,cover;
          colour=lieOn(colour,localPoint.xz,1.,lieKeeps(colour),film,cover);
          colour=mix(colour,haze/max(tint,vec3(.05)),film*.22*pow(1.-clamp(-normalize(eye).y,0.,1.),2.));
          light=mix(light,1.,.35*cover);
        }
        vec3 surface=colour*light*tint;
        ${river?'surface=riverSurface(surface,localPoint);':''}
        gl_FragColor=vec4(mix(surface,haze,air),1.);
      }`,
  });
  const mesh=new T.Mesh(base?.mesh.geometry??groundGeometry(T,field,handheld),material);
  return {mesh,field,layers,credit:field.credit,source:field.source,hasPhotos:layers.length>0,
    setLight(tint,haze,density,lie=[0,0,0,0]){
      uniforms.lie.value=lie;
      uniforms.tint.value.copy(tint);uniforms.haze.value.copy(haze);uniforms.density.value=density;
    },
    dispose(){
      mesh.removeFromParent();if(!base)mesh.geometry.dispose();material.dispose();
      for(const {map} of detail)map.dispose();
      river?.dispose();
    }};
}
