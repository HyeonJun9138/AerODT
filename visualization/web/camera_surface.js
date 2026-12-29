// Read-only rendering geometry. Never alters an observed asset's altitude.
export function pickGround(camera,scene,screen,result) {
  const ray=camera.getPickRay(screen);
  return (ray && scene.globe.pick(ray,scene,result)) || camera.pickEllipsoid(screen,scene.globe.ellipsoid,result);
}
export function clearanceHeight(height,groundHeight,clearance=20) {
  return Math.max(height,(Number.isFinite(groundHeight)?groundHeight:0)+clearance);
}
// The engine keeps the camera off the ground as well, by the height it last looked up under it. It looks again when a
// picture begins after one in which the camera had moved, so for a picture or two after a cut that is still the ground of
// the place the camera has left: from over a mountain to an aircraft lower than its top, the camera was lifted off the
// aircraft and stayed there, looking down on it (2026-12-29). With this it looks under the place where the camera is now,
// before it moves the camera. One look a picture while the camera moves, as before, and none while it stands.
export function lookBelowFirst(scene) {
  const begin=scene?.initializeFrame;
  if(typeof begin!=='function')return;
  let x,y,z;
  scene.initializeFrame=function(...args){
    const at=this.camera?.positionWC;
    if(at&&(at.x!==x||at.y!==y||at.z!==z)){({x,y,z}=at);this._globeHeightDirty=true;}
    return begin.apply(this,args);
  };
}
export class SurfaceReadiness {
  constructor(){this.anchor=null;this.radius=0;}
  update(providerReady,tilesLoaded,position,height) {
    if(!providerReady || !position || height>25000){this.anchor=null;return false;}
    if(tilesLoaded){
      this.anchor={x:position.x,y:position.y,z:position.z};this.radius=Math.max(20000,height*10);return true;
    }
    // Keep a loaded local surface while the camera stays in the same region.
    // Following an object pans every frame, so the frame in which every tile
    // has finished may not come for a while; a 2 km radius dropped the
    // buildings a few seconds into every pursuit. A distant jump must still
    // await its own terrain, not reuse the previous region.
    return !!this.anchor && Math.hypot(position.x-this.anchor.x,position.y-this.anchor.y,position.z-this.anchor.z)<this.radius;
  }
}
