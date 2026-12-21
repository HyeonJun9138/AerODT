import {Material} from 'three';

// A windscreen makes Three draw the opaque road scene into a linear target
// and then into the sRGB screen. Each pass can keep its own GPU program
// while reading the same material, geometry, textures and live tint.
export function separateOpticalPasses(renderer){
  const draw=renderer.renderBufferDirect,groups=new Map();
  function forget(source){
    const group=groups.get(source);
    source.removeEventListener('dispose',group.dispose);
    for(const view of group.views.values())Material.prototype.dispose.call(view);
    groups.delete(source);
  }
  renderer.renderBufferDirect=function(camera,scene,geometry,material,object,range){
    const target=renderer.getRenderTarget();
    if(target&&!target.isXRRenderTarget&&!material.transparent&&!material.transmission&&
       (material.isMeshBasicMaterial||material.isMeshStandardMaterial)&&material.onBeforeCompile===Material.prototype.onBeforeCompile){
      const source=material;
      let group=groups.get(source);
      if(!group){
        group={views:new Map(),dispose:()=>forget(source)};
        groups.set(source,group);source.addEventListener('dispose',group.dispose);
      }
      const kind=object.isInstancedMesh?'instanced':object.isSkinnedMesh?'skinned':'mesh';
      let view=group.views.get(kind);
      if(!view){
        const identity=new Material();
        view=Object.create(source,{
          id:{value:identity.id},uuid:{value:identity.uuid},
          _listeners:{value:undefined,writable:true},
        });
        group.views.set(kind,view);
      }
      material=view;
    }
    return draw.call(renderer,camera,scene,geometry,material,object,range);
  };
  return ()=>{
    renderer.renderBufferDirect=draw;
    for(const source of groups.keys())forget(source);
  };
}
