import * as T from 'three';

const base='/visual-assets/environment/urban_photography/';
const projections=new WeakMap();
export const libraryPhotoProjection=material=>projections.get(material);

export async function registerBronzePhotographs(gltf) {
  let figure;
  gltf.scene.traverse(node=>{if(node.userData.fieldPhotographs)figure=node;});
  if(!figure)return;
  const {atlas,cameras}=figure.userData.fieldPhotographs;
  const map=await gltf.parser.getDependency('texture',atlas);
  map.flipY=false;map.colorSpace=T.SRGBColorSpace;
  map.generateMipmaps=false;map.minFilter=map.magFilter=T.LinearFilter;map.needsUpdate=true;
  const uniforms={
    bronzeField:{value:map},bronzeR:{value:cameras.map(c=>new T.Matrix3().set(...c.rotation.flat()))},
    bronzeEye:{value:cameras.map(c=>new T.Vector3(...c.eye))},
    bronzeK:{value:cameras.map(c=>new T.Vector4(...c.intrinsics))},
    bronzeRect:{value:cameras.map(c=>new T.Vector4(...c.rect))},
    bronzeGain:{value:cameras.map(c=>new T.Vector3(...c.gain))},bronzeBias:{value:cameras.map(c=>new T.Vector3(...c.bias))},
    bronzeRange:{value:cameras.map(c=>new T.Vector2(...c.depth))}
  };
  const parts=figure.getObjectsByProperty('isMesh',true);
  const patina=parts.map(node=>node.material).find(m=>m.name==='Bronze patina');
  if(!patina)return;
  const old=new Set(parts.map(node=>node.material));old.delete(patina);
  for(const mesh of parts)mesh.material=patina;
  for(const mat of old){mat.map?.dispose();mat.dispose();}
  patina.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,uniforms);
    shader.vertexShader='varying vec3 bronzePoint,bronzeViewer;\n'+shader.vertexShader.replace('#include <begin_vertex>',
      `#include <begin_vertex>
      bronzePoint=position;
      vec3 delta=cameraPosition-modelMatrix[3].xyz;
      bronzeViewer=vec3(dot(delta,modelMatrix[0].xyz),dot(delta,modelMatrix[1].xyz),dot(delta,modelMatrix[2].xyz));`);
    shader.fragmentShader=`varying vec3 bronzePoint,bronzeViewer;
      uniform sampler2D bronzeField;
      uniform mat3 bronzeR[3];uniform vec3 bronzeEye[3],bronzeGain[3],bronzeBias[3];uniform vec4 bronzeK[3],bronzeRect[3];uniform vec2 bronzeRange[3];
      `+shader.fragmentShader.replace('#include <opaque_fragment>',`
        vec3 fieldRGB=vec3(0.);
        float totalWeight=0.,coverage=0.;
        for(int i=0;i<3;i++){
          vec3 src=bronzeEye[i]-bronzePoint, optical=bronzeR[i]*(-src);
          vec2 uv=bronzeK[i].zw+bronzeK[i].xy*optical.xy/max(.01,optical.z);
          if(optical.z<=0.||any(lessThan(uv,vec2(0.)))||any(greaterThan(uv,vec2(1.))))continue;
          vec4 pixel=texture2D(bronzeField,bronzeRect[i].xy+uv*bronzeRect[i].zw);
          float z=mix(bronzeRange[i].x,bronzeRange[i].y,(pixel.a*255.-1.)/254.);
          float visible=step(.003,pixel.a)*(1.-smoothstep(.13,.36,abs(optical.z-z)));
          float cosAngle=dot(normalize(src),normalize(bronzeViewer-bronzePoint));
          float support=visible*smoothstep(.35,.80,cosAngle);
          float baseline=distance(bronzeViewer,bronzeEye[i])/length(src);
          float weight=support*exp(16.*(cosAngle-1.))/(.003+baseline*baseline);
          vec3 matched=clamp(pixel.rgb*bronzeGain[i]+bronzeBias[i],0.,1.);
          fieldRGB+=weight*mix(pixel.rgb,matched,smoothstep(.03,.45,baseline));
          totalWeight+=weight;coverage=max(coverage,support);
        }
        outgoingLight=mix(outgoingLight,fieldRGB/max(totalWeight,.0000001),coverage);
        #include <opaque_fragment>`);
  };
  patina.customProgramCacheKey=()=>'bronze-three-field-photographs';
  patina.addEventListener('dispose',()=>map.dispose());
}

// A photograph (3840 x 2560 and 4096 x 1774 WebP) or visibility map decoded off this thread. Handed to the graphics card
// as an image, each photograph was decoded and sent up on the page's thread when the library first came into a
// camera's view, 120 to 170 ms each and once for every renderer: the flight's picture stood still (2026-12-12).
async function decodedMap(url,signal,data){
  const reply=await fetch(url,{signal});
  if(!reply.ok)throw Error('Library photograph unavailable');
  const bitmap=await createImageBitmap(await reply.blob(),
    {imageOrientation:'none',premultiplyAlpha:'none',colorSpaceConversion:data?'none':'default'});
  const map=new T.Texture(bitmap);map.needsUpdate=true;
  map.addEventListener('dispose',()=>bitmap.close());
  return map;
}

export async function registerLibraryPhotographs(model,signal) {
  const reply=await fetch(base+'sanghuh_cameras.json',{signal});
  if(!reply.ok)throw Error('Library photo calibration unavailable');
  const calibration=await reply.json(),maps=[];
  const jobs=calibration.flatMap(c=>[decodedMap(base+c.file,signal,false),decodedMap(base+'sanghuh_'+c.id+'_visibility.png',signal,true)]);
  const results=await Promise.allSettled(jobs);
  for(const result of results)if(result.status==='fulfilled')maps.push(result.value);
  if(maps.length!==4||signal?.aborted){for(const map of maps)map.dispose();return;}
  const uniforms={libraryPhotoStrength:{value:1}};
  calibration.forEach((c,i)=>{
    const color=maps[2*i],depth=maps[2*i+1];
    color.flipY=depth.flipY=false;color.colorSpace=T.SRGBColorSpace;color.anisotropy=8;
    depth.generateMipmaps=false;depth.minFilter=depth.magFilter=T.NearestFilter;
    const [w,h]=c.resolution;
    uniforms['libColor'+i]={value:color};uniforms['libDepth'+i]={value:depth};
    uniforms['libRotation'+i]={value:new T.Matrix3().set(...c.world_to_camera.flat())};
    uniforms['libEye'+i]={value:new T.Vector3(...c.eye)};
    uniforms['libIntrinsics'+i]={value:new T.Vector4(c.focal/w,c.focal/h,c.principal[0]/w,c.principal[1]/h)};
  });
  const materials=new Map();
  model.traverse(root=>{
    // All these primitives are authored directly in the surveyed building frame.
    const name=(root.userData.name??root.name).replaceAll('_',' ');
    if(!['Photographed entrance','Enclosed recessed storeys','Entrance stair flights','Sanghuh Memorial Library inscription'].includes(name))return;
    root.traverse(node=>{
      if(!node.isMesh)return;
      const original=node.material;
      if(!materials.has(original)){
        const mat=original.clone();materials.set(original,mat);projections.set(mat,uniforms);
        mat.onBeforeCompile=shader=>applyLibraryPhotographs(shader,uniforms);
        mat.customProgramCacheKey=()=>'library-source-photography';
      }
      node.material=materials.get(original);
    });
  });
  let users=materials.size;
  if(!users){for(const map of maps)map.dispose();return;}
  for(const mat of materials.values())mat.addEventListener('dispose',()=>{
    if(--users===0)for(const map of maps)map.dispose();
  });
  model.userData.registeredPhotographs=calibration.map(c=>c.id);
}

export function applyLibraryPhotographs(shader,uniforms) {
  Object.assign(shader.uniforms,uniforms);
  shader.vertexShader='varying vec3 libPoint,libViewer;\n'+shader.vertexShader.replace('#include <begin_vertex>',`#include <begin_vertex>
    libPoint=position;
    vec3 viewerOffset=cameraPosition-modelMatrix[3].xyz;
    libViewer=vec3(dot(viewerOffset,modelMatrix[0].xyz),dot(viewerOffset,modelMatrix[1].xyz),dot(viewerOffset,modelMatrix[2].xyz));`);
  shader.fragmentShader=`varying vec3 libPoint,libViewer;
    uniform sampler2D libColor0,libColor1,libDepth0,libDepth1;
    uniform mat3 libRotation0,libRotation1;
    uniform vec3 libEye0,libEye1;
    uniform vec4 libIntrinsics0,libIntrinsics1;
    uniform float libraryPhotoStrength;
    vec4 observedLibrary(sampler2D image,sampler2D visibility,mat3 R,vec3 eye,vec4 K){
      vec3 view=R*(libPoint-eye);
      if(view.z<=.01)return vec4(0.);
      vec2 uv=K.zw+K.xy*view.xy/view.z;
      if(any(lessThan(uv,vec2(.002)))||any(greaterThan(uv,vec2(.998))))return vec4(0.);
      vec3 packedDepth=texture2D(visibility,uv).rgb;
      float z=dot(floor(packedDepth.rg*255.+.5),vec2(256.,1.))*.01;
      float visible=packedDepth.b*(1.-smoothstep(.20,.65,abs(z-view.z)));
      float angle=dot(normalize(eye-libPoint),normalize(libViewer-libPoint));
      float weight=visible*smoothstep(.47,.94,angle);
      return vec4(texture2D(image,uv).rgb,weight);
    }
    `+shader.fragmentShader.replace('#include <opaque_fragment>',`
      vec4 fieldA=observedLibrary(libColor0,libDepth0,libRotation0,libEye0,libIntrinsics0);
      vec4 fieldB=observedLibrary(libColor1,libDepth1,libRotation1,libEye1,libIntrinsics1);
      float wa=fieldA.a/(1.+distance(libViewer,libEye0)),wb=fieldB.a/(1.+distance(libViewer,libEye1));
      vec3 fieldColor=(fieldA.rgb*wa+fieldB.rgb*wb)/max(.000001,wa+wb);
      outgoingLight=mix(outgoingLight,fieldColor,libraryPhotoStrength*.96*max(fieldA.a,fieldB.a));
      #include <opaque_fragment>`);
}

