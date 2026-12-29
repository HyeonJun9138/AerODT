import {COVER_GLSL} from './film_cover.js';

// Night windows on the photographic geometry. Evaluate in local city metres,
// independent of the turntable, print tile or camera. Horizontal surfaces
// retain their own aerial colour.
const facadeLight=`
  vec3 pos=cityMetres;
  vec3 wall=abs(normalize(cross(dFdx(pos),dFdy(pos))));
  vec2 face=wall.x>wall.z?pos.zx:pos.xz;
  vec2 cell=vec2(face.x/3.2,pos.y/3.55);
  vec2 footprint=fwidth(cell);
  vec2 room=floor(cell);
  float side=floor(face.y*.5);
  float block=fract(sin(side*.37+13.1)*437.22);
  float rand=fract(sin(dot(room+side,vec2(12.9898,78.233)))*4375.85);
  vec2 uv=abs(fract(cell)-.5);
  vec2 window=1.-smoothstep(vec2(.31,.24)-footprint*.45,vec2(.31,.24)+footprint*.45+.0001,uv);
  float lit=window.x*window.y*smoothstep(.49,.73,rand)*(.09+rand*rand*.68);
  vec3 office=mix(vec3(1.,.49,.19),vec3(.26,.69,1.),step(.46,block));
  vec3 accent=mix(vec3(.02,.68,1.),vec3(1.,.035,.39),step(.57,block));
  float band=step(.93,fract((cell.y+.13)*.125))*step(.65,block);
  float strip=step(.97,fract(cell.x*.24))*step(.74,block);
  float fade=1.-smoothstep(.65,2.2,max(footprint.x,footprint.y));
  float strength=(1.-smoothstep(.15,.73,wall.y))*smoothstep(1.,6.,pos.y);
  diffuseColor.rgb+=strength*(office*mix(.055,lit,fade)+neonFactor*accent*(.055+lit*.27+fade*(band+strip)*1.4));
`;

// Rain runs off the fronts and darkens them; snow lies on the roofs.
const roofCover=`
  if(lie.x+lie.y>0.){
    float film,cover,up=smoothstep(.55,.9,abs(normalize(cross(dFdx(cityMetres),dFdy(cityMetres))).y));
    diffuseColor.rgb=lieOn(diffuseColor.rgb,cityMetres.xz,up,1.,film,cover);
  }
`;

// The air of a clear night takes nothing from a lamp that its size does not say already. A lamp is seen farther than a wall.
const CLEAR_NIGHT=.000093;
// The far towers by night, under an open sky.
const SKYLINE='#0d1732';
// `mood` is what the weather and the hour of the film were worked out to (film_weather.js).
export function cityLighting(group,tint,{night,neon,closed,lie,haze},inverse){
  group?.traverse(mesh=>{
    const material=mesh.material;
    if(material?.userData?.air)material.userData.air.value=Math.max(0,haze-CLEAR_NIGHT)*.75;
    if(!material?.map&&!material?.userData?.skyline)return;
    if(material.map)material.color.copy(tint);else material.color.set(closed&&!neon?'#1d1b18':SKYLINE);
    if(!night&&!(lie?.[0]+lie?.[1]>0)&&!material.userData.cityLights)return;
    if(!material.userData.cityLights){
      const mode=material.userData.cityLights={value:0},laid=material.userData.cityLie={value:[0,0,0,0]};
      material.onBeforeCompile=shader=>{
        shader.uniforms.cityFrame={value:inverse};
        shader.uniforms.neonFactor=mode;shader.uniforms.lie=laid;shader.uniforms.lieLight={value:material.color};
        shader.vertexShader='uniform mat4 cityFrame; varying vec3 cityMetres;\n'+shader.vertexShader.replace(
          '#include <project_vertex>','#include <project_vertex>\ncityMetres=(cityFrame*modelMatrix*vec4(transformed,1.)).xyz;');
        shader.fragmentShader='uniform float neonFactor; varying vec3 cityMetres;\n'+COVER_GLSL+shader.fragmentShader.replace(
          '#include <color_fragment>','#include <color_fragment>\n'+roofCover+'\nif(neonFactor>=0.){'+facadeLight+'}');
      };
      material.needsUpdate=true;
    }
    material.userData.cityLights.value=neon?1:night?0:-1;
    material.userData.cityLie.value=lie??[0,0,0,0];
  });
}

// Keep the original road registration (OSM NL01). Render one point batch
// for the whole view, without adding a 3D object per light or per street.
export function roadLights(T,map,field,exclusion){
  const {points,offsets,cols,rows,longitude,latitude}=map;
  const [north,east]=field.frame.ne(longitude*Math.PI/180,latitude*Math.PI/180);
  const positions=[],colours=[],range=6500;
  for(let c=0;c<cols*rows;c++){
    const x0=east+(c%cols-cols/2)*4096,z0=-north-(Math.floor(c/cols)-rows/2)*4096;
    if(x0>range||z0< -range||x0+4096< -range||z0-4096>range)continue;
    for(let i=offsets[c];i<offsets[c+1];i++){
      const p=points[i],code=p>>>24,x=x0+(p&4095),z=z0-((p>>>12)&4095);
      const d2=x*x+z*z;
      if(d2>range*range||d2<exclusion*exclusion)continue;
      const h=field.elevation(x,z);
      if(h==null)continue;
      positions.push(x,h+((code&4)?17:8),z);
      const strength=[.38,.75,1.2,1.6][code&3],cool=((code>>3)&7)/7;
      colours.push(strength*(1-.52*cool),strength*(.42+.35*cool),strength*(.1+.9*cool));
    }
  }
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(colours,3));
  const mat=new T.PointsMaterial({size:1,vertexColors:true,transparent:true,depthWrite:false,
    blending:T.AdditiveBlending,fog:false});
  mat.userData.air={value:0};
  mat.onBeforeCompile=shader=>{
    shader.uniforms.air=mat.userData.air;
    shader.vertexShader='uniform float air;\n'+shader.vertexShader.replace('#include <logdepthbuf_vertex>',`
      float span=scale/max(1.,-mvPosition.z);
      gl_PointSize=clamp(9.*span,1.7,18.);
      vColor*=(1.-smoothstep(2300.,6500.,-mvPosition.z))*exp(-air*air*mvPosition.z*mvPosition.z);
      #include <logdepthbuf_vertex>`);
    shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
      vec2 uv=gl_PointCoord*2.-1.;
      float d=dot(uv,uv);
      diffuseColor.a*=exp(-d*11.)+.18*exp(-d*3.);
      #include <opaque_fragment>`);
  };
  return new T.Points(geometry,mat);
}

// Reuse the dashboard's surveyed skyline beyond the photographic neighbourhood.
function towers(T,site,field,asset,{siteFrame,skylineMesh}){
  const {point,east,up,north}=siteFrame(site.longitude,site.latitude,field.reference);
  const sites=asset.sites.filter(([,lon,lat])=>{
    const distance=Math.hypot(...field.frame.ne(lon*Math.PI/180,lat*Math.PI/180));
    return distance>1850&&distance<8800;
  });
  const {positions,indices}=skylineMesh({...asset,sites},(lon,lat)=>{
    const [n,e]=field.frame.ne(lon*Math.PI/180,lat*Math.PI/180);
    return field.reference+(field.elevation(e,-n)??0);
  });
  const local=new Float32Array(positions.length);
  for(let i=0;i<positions.length;i+=3){
    const x=positions[i]-point[0],y=positions[i+1]-point[1],z=positions[i+2]-point[2];
    const dot=a=>x*a[0]+y*a[1]+z*a[2];
    local.set([dot(east),dot(up),-dot(north)],i);
  }
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.BufferAttribute(local,3));
  geometry.setIndex(new T.BufferAttribute(indices,1));
  const material=new T.MeshBasicMaterial({color:SKYLINE,side:T.DoubleSide});
  material.userData.skyline=true;
  return new T.Mesh(geometry,material);
}

export async function nightDistrict(T,site,field,signal){
  const [{DISTRICT_BOUNDS},{parseLamps},skyline]=await Promise.all([
    import('/visualization/district_silhouettes.js'),import('/visualization/night_road_raster.js'),import('/visualization/skyline_mesh.js')]);
  const {longitude:x,latitude:y}=site;
  const region=Object.keys(DISTRICT_BOUNDS).find(key=>{
    const [w,s,e,n]=DISTRICT_BOUNDS[key];return x>=w&&x<=e&&y>=s&&y<=n;
  });
  if(!region)return null;
  const path='/visual-assets/environment/street_lights/'+region;
  const [map,asset]=await Promise.all([
    fetch(path+'.bin',{signal}).then(r=>r.ok?r.arrayBuffer():null).then(parseLamps).catch(()=>null),
    fetch(path+'_skyline.json',{signal}).then(r=>r.ok?r.json():null).catch(()=>null)]);
  signal.throwIfAborted();
  const group=new T.Group();
  const exclusion=Math.max(0,...(site.layout?.platform?.corners_m??[]).map(p=>Math.hypot(...p)));
  if(map)group.add(roadLights(T,map,field,exclusion));
  if(skyline.validCatalog(asset,region))group.add(towers(T,site,field,asset,skyline));
  return group;
}
