import * as T from 'three';

// Six directions of the calibrated camera mosaic supply irradiance and glossy
// reflections for the inserted vehicle. The probe contains only camera pixels.
export class CameraEnvironmentLight {
  constructor(renderer, projection) {
    this.renderer=renderer;
    this.projection=projection;
    this.capture=new T.Scene();
    this.dome=new T.Mesh(new T.SphereGeometry(1,32,24),projection.material);
    this.capture.add(this.dome);
    this.cube=new T.WebGLCubeRenderTarget(64,{type:T.HalfFloatType,depthBuffer:false});
    this.camera=new T.CubeCamera(.04,2,this.cube);
    this.filter=new T.PMREMGenerator(renderer);
  }
  update(pose) {
    if(this.lastPose===pose&&this.filtered)return this.filtered.texture;
    this.lastPose=pose;
    const t=Number.isFinite(pose.time_s)?pose.time_s:performance.now()/1000;
    const heading=Number.isFinite(pose.heading_deg)?pose.heading_deg:0;
    const turn=Math.abs(((heading-this.heading+540)%360)-180);
    if (this.filtered && pose.scene===this.scene && t>=this.time && t-this.time<.9 && turn<15) return this.filtered.texture;
    const u=this.projection.uniforms;
    const previous=[u.directionsOnly.value,u.estimateRanges.value,u.useRanges.value];
    try {
      u.directionsOnly.value=true;
      u.estimateRanges.value=false;
      u.useRanges.value=false;
      this.camera.update(this.renderer,this.capture);
      this.filtered=this.filter.fromCubemap(this.cube.texture,this.filtered??null);
      this.time=t;this.heading=heading;this.scene=pose.scene;
      return this.filtered.texture;
    } finally {
      [u.directionsOnly.value,u.estimateRanges.value,u.useRanges.value]=previous;
    }
  }
  dispose() {
    this.dome.geometry.dispose();
    this.filtered?.dispose();
    this.cube.dispose();
    this.filter.dispose();
  }
}
