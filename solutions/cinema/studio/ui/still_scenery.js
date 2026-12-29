// A still has one known view. Resolve its distant geometry once, at print
// resolution, before taking the many light samples of the aircraft and deck.
// Only the export target is refined. Nothing is inserted in the live cache.
import {aerial,neighbourhood} from './flight_scenery.js';
import {groundSurface} from './film_terrain.js';
import {exposureLight,riverForExposure} from './still_weather.js';
import {cityLighting} from './city_lighting.js';

export function sceneryBudget(width,height,samples,handheld){
  const quality=samples>=128?2:samples>=32?1:0;
  const scale=handheld?1:Math.max(1,Math.min([1,1.35,2][quality],Math.sqrt(17e6/(width*height))));
  return {
    width:Math.round(width*scale),height:Math.round(height*scale),
    radius:handheld?3500:[4600,6000,7500][quality],
    near:handheld?600:[850,1400,1750][quality],
    middle:handheld?1400:[2000,3100,3800][quality],
    batch:handheld?4:14,maxTiles:handheld?175:[360,620,900][quality],
    // The base already has all four low resolution maps. Request only
    // tiles in front of the lens for the finer layers.
    maps:handheld?[[15,8],[17,8],[18,6]]:quality===0?
      [[14,8],[16,10],[17,12],[18,10]]:
      [[14,10],[16,14],[17,16],[18,16],[19,12]],
  };
}

// Coordinates in the same east / up / south frame as the site's B3DM tiles.
// Keep towers in the frame even if their footprint is just below the picture.
export function sceneryView(T,camera,world){
  camera.updateMatrixWorld(true);world.updateWorldMatrix(true,false);
  const transform=new T.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(world.matrixWorld);
  const frustum=new T.Frustum().setFromProjectionMatrix(transform);
  const inverse=world.matrixWorld.clone().invert();
  const heading=camera.getWorldDirection(new T.Vector3()).transformDirection(inverse);
  const origin=camera.getWorldPosition(new T.Vector3()).applyMatrix4(inverse);
  const box=new T.Box3();
  function visible(b,ground=false){
    box.min.set(b.w,-120,-b.n);
    box.max.set(b.e,ground?Math.min(850,60+.16*Math.hypot(b.w,b.n)):800,-b.s);
    return frustum.intersectsBox(box);
  }
  return {visible,heading,origin};
}

async function detailMaps(scenery,view,budget,signal,progress){
  const maps=[],site=scenery.site;
  const length=40075016.7*Math.cos(site.latitude*Math.PI/180);
  for(const [i,[zoom,side]] of budget.maps.entries()){
    signal.throwIfAborted();
    const span=length/2**zoom;
    const map=await aerial(scenery.document,site,signal,zoom,{
      side,shiftX:view.origin.x/span+side*.34*view.heading.x,shiftY:view.origin.z/span+side*.34*view.heading.z,
      visible:box=>view.visible(box,true),tick:part=>progress((i+part)/budget.maps.length),
    });
    if(map)maps.push(map);
    progress((i+1)/budget.maps.length);
  }
  return maps;
}

// Preserve the measured depth at every pixel, including buildings in front
// of the aircraft. The sub-frustum moves for each 8K output tile, but the
// texture coordinates still address the same full exposure.
function screenLayer(T,stage,target,options,light){
  const {scenery,scene}=stage;
  const uniforms={colour:{value:target.texture},depths:{value:target.depthTexture},
    clip:{value:new T.Vector2(stage.camera.near,stage.camera.far)},air:{value:light.haze},
    size:{value:new T.Vector2(options.width,options.height)},origin:{value:new T.Vector2()}};
  const material=new T.ShaderMaterial({uniforms,depthWrite:true,depthTest:true,depthFunc:T.AlwaysDepth,
    vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:`
      uniform sampler2D colour,depths;
      uniform vec2 size,origin,clip;
      uniform vec3 air;
      void main(){
        vec2 uv=(origin+gl_FragCoord.xy)/size;
        float z=texture2D(depths,uv).r;
        float distanceM=clip.x*clip.y/(clip.y*(1.-z)+clip.x*z);
        float farAmount=smoothstep(200.,5400.,distanceM);
        vec3 rgb=texture2D(colour,uv).rgb;
        // Finite lens resolution and air between buildings reduce contrast
        // gradually. Neither the aircraft nor its nearby deck is filtered.
        vec2 d=vec2(.34+.78*farAmount)/2160.*vec2(size.y/size.x,1.);
        vec3 around=texture2D(colour,uv+d).rgb+texture2D(colour,uv-d).rgb
          +texture2D(colour,uv+vec2(d.x,-d.y)).rgb+texture2D(colour,uv+vec2(-d.x,d.y)).rgb;
        rgb=mix(rgb,around*.25,.13+.55*farAmount);
        float luma=dot(rgb,vec3(.2126,.7152,.0722));
        rgb=mix(rgb,vec3(luma),.18*farAmount);
        float scatter=(1.-exp(-distanceM*.000022))*(1.-smoothstep(9500.,25500.,distanceM));
        gl_FragColor=vec4(mix(rgb,air,scatter),1.);
        gl_FragDepth=z;
      }`});
  const layer=new T.Mesh(new T.PlaneGeometry(2,2),material);
  layer.frustumCulled=false;layer.renderOrder=-20;
  // Detailed photo batches replace the distant preview towers. Keep road lights.
  const towers=scenery.night?.children.find(node=>node.material?.userData?.skyline);
  const visible=[scenery.sky,scenery.city,scenery.terrain?.mesh,towers].filter(Boolean).map(node=>[node,node.visible]);
  for(const [node] of visible)node.visible=false;
  scene.add(layer);
  return {
    tile(x,y,height){
      uniforms.origin.value.set(x-options.shiftX,options.height-height-y+options.shiftY);
    },
    dispose(){
      for(const [node,show] of visible)node.visible=show;
      layer.removeFromParent();layer.geometry.dispose();material.dispose();target.dispose();
    }
  };
}

export async function renderStillScenery(stage,options){
  const {renderer,scenery,parts:{THREE:T}}=stage;
  const {width,height,shiftX,shiftY,samples,signal,onProgress}=options;
  const {handheld,terrain,site}=scenery;
  const budget=sceneryBudget(width,height,samples,handheld);
  const camera=stage.camera.clone();
  camera.setViewOffset(width,height,shiftX,shiftY,width,height);
  const view=sceneryView(T,camera,scenery.world);
  const light=exposureLight(stage,view);
  const world=scenery.world.clone(false),scene=new T.Scene();
  scene.fog=scenery.fog.clone();
  scene.fog.color.copy(light.haze);
  scene.fog.density=Math.max(.000145,scenery.haze);
  scene.add(world);
  const target=new T.WebGLRenderTarget(budget.width,budget.height,{type:T.HalfFloatType,
    depthTexture:new T.DepthTexture(budget.width,budget.height,T.UnsignedIntType),generateMipmaps:false});
  // Draw a batch and return the renderer to the page while the next one
  // loads. Do not clear the earlier colours or the shared depth attachment.
  function draw(clear=false){
    signal.throwIfAborted();
    const prior=renderer.getRenderTarget(),autoClear=renderer.autoClear;
    try{
      renderer.setRenderTarget(target);renderer.autoClear=clear;
      renderer.render(scene,camera);
    }finally{renderer.setRenderTarget(prior);renderer.autoClear=autoClear;}
  }
  try{
    onProgress(0,'날씨 렌더링');
    const sky=scenery.sky.clone(false);
    sky.material=scenery.sky.material.clone();
    sky.material.defines={STILL_SKY:1};
    Object.assign(sky.material.uniforms,light.sky);
    sky.material.uniforms.horizon.value.copy(light.haze);
    scene.add(sky);
    try{draw(true);}finally{sky.removeFromParent();sky.material.dispose();}
    onProgress(.06,'날씨 렌더링');
    if(world.visible){
      if(!terrain)throw new Error('지형 고도 자료 수신 실패');
      const maps=await detailMaps(scenery,view,budget,signal,f=>onProgress(.06+f*.33,'항공사진 준비 중'));
      signal.throwIfAborted();
      const river=await riverForExposure(T,site,view,light,signal).catch(()=>null);
      signal.throwIfAborted();
      const ground=groundSurface(T,terrain.field,maps,handheld,terrain,river);
      ground.setLight(light.tint,light.haze,scenery.haze,light.mood.lie);
      world.add(ground.mesh);
      try{draw();}finally{ground.dispose();}
      const port=site.layout?await import('./film_vertiport.js'):null;
      const result=await neighbourhood(T,site,signal,f=>onProgress(.39+f*.61,'건물 정밀 렌더링'),
        port,handheld,terrain.field,{...budget,visible:view.visible,render:batch=>{
          cityLighting(batch,light.tint,scenery.mood,scenery.cityFrame);
          world.add(batch);
          try{draw();}finally{batch.removeFromParent();}
        }}).catch(error=>{
          if(signal.aborted||!scenery.city)throw error;
          return {loaded:0};
        });
      signal.throwIfAborted();
      if(!result.loaded&&scenery.city){
        // The detailed catalogue may be temporarily unavailable.
        const preview=scenery.city.clone();world.add(preview);draw();
      }
    }
    signal.throwIfAborted();
    return screenLayer(T,stage,target,options,light);
  }catch(error){target.dispose();throw error;}
}
