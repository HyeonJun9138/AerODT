// The engine draws entities that share a painted surface as one batch, with a material of its own for each batch. It removes
// the batch's primitive when the last entity goes and leaves the material, whose pictures then stay on the card until the
// browser happens to collect them: a vertiport coming near and going again left some 11 MB each time. Here they go with it.
const followed=new WeakSet();

export function releaseBatchMaterials(C){
  const proto=C?.StaticGeometryPerMaterialBatch?.prototype;
  if(typeof proto?.add!=='function'||followed.has(proto))return false;
  followed.add(proto);
  const add=proto.add;
  proto.add=function(...given){
    const out=add.apply(this,given),batch=this._items?.at(-1);
    // The class of a batch is the engine's own affair: it is met with the first one.
    if(batch){follow(C,Object.getPrototypeOf(batch));proto.add=add;}
    return out;
  };
  return true;
}
function follow(C,proto){
  const destroy=proto.destroy;
  if(typeof destroy!=='function')return;
  proto.destroy=function(){
    const {material,depthFailMaterial}=this;
    destroy.call(this);
    for(const own of new Set([material,depthFailMaterial]))if(own&&!own.isDestroyed?.()&&!lent(C,own))own.destroy?.();
  };
}
// A texture handed to a material, not painted by it, may have other users.
const lent=(C,material)=>Object.values(material.uniforms??{}).some(value=>C.Texture&&value instanceof C.Texture);
