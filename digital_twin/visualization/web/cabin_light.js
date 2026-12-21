// The light inside the aircraft the pilot sits in. Without it the whole cabin came out black, even at
// noon (2026-11-22, measured in the cockpit view: the lower half of the picture averaged 5 of 255):
//  * the cockpit turns the shadow map on, and the airframe then shades its own inside. A shadow map
//    cannot see that the canopy is glass, so the roof throws a shadow over everything below it;
//  * what is left is the model's own fill light. These models are loaded without an environment map
//    (visual_asset_loader.js: a cube map per aircraft costs more than it is worth from outside), so
//    the sky reaches the inside as very little.
// So while the pilot is in, the aircraft still casts its shadow on the ground but is no longer shaded by
// its own, and its fill light is stronger. Both are given back when the pilot gets out.
// The numbers are for a cabin that reads at every hour. Measured in the KP-2A cockpit at noon, sunset
// and night they lift the lower half of the pilot's picture from 2-5 to 14-21 (of 255) and the console
// view from 2-6 to 25-33.
export const CABIN_LIGHT=Object.freeze({diffuse:3,specular:1.5});

export class CabinLight{
 constructor(C){this.C=C;this.model=null;this.saved=null;}
 // `model` is the model the pilot is in while the cockpit is open, and null otherwise.
 update(model){
  const next=model&&!model.isDestroyed?.()?model:null;
  if(next===this.model)return;
  this.release();
  if(next)this.apply(next);
 }
 apply(model){
  const C=this.C,saved={},ibl=model.imageBasedLighting;
  if(C.ShadowMode&&C.ShadowMode.CAST_ONLY!==undefined&&'shadows' in model){
   saved.shadows=model.shadows;model.shadows=C.ShadowMode.CAST_ONLY;
  }
  if(C.Cartesian2&&ibl?.imageBasedLightingFactor){
   saved.factor=C.Cartesian2.clone(ibl.imageBasedLightingFactor);
   ibl.imageBasedLightingFactor=new C.Cartesian2(CABIN_LIGHT.diffuse,CABIN_LIGHT.specular);
  }
  this.model=model;this.saved=saved;
 }
 release(){
  const {model,saved}=this;this.model=null;this.saved=null;
  if(!model||model.isDestroyed?.())return;
  if('shadows' in saved)model.shadows=saved.shadows;
  if(saved.factor&&model.imageBasedLighting)model.imageBasedLighting.imageBasedLightingFactor=saved.factor;
 }
}
