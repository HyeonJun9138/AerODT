import {FISHEYE_QUADRANTS, FisheyeAtlas, SUBVIEW_FOV} from './drone_fisheye.js';

// Rows in the transmitted image, from left to right. Camera calibration lives in the aircraft package.
export const CAMERA_ORDER = Object.freeze(['up', 'down', 'left', 'right']);

export class DroneCameraRig {
  constructor(C, viewer, spec, canvas) {
    this.C = C;
    this.viewer = viewer;
    this.spec = spec;
    const native=[...(spec.vertical_mounts??[]),...(spec.lateral_mounts??[])];
    const mounts=[...CAMERA_ORDER.map(id=>native.find(m=>m.id===id)??spec.mounts.find(m=>m.id===id)),...(spec.axial_mounts??[])];
    this.mounts = mounts.map(mount => {
      // Cesium's oriented model frame is forward, left, up. The package is forward, right, down.
      const body = ([forward, right, down]) => new C.Cartesian3(forward, -right, -down);
      const direction = body(mount.direction_frd), up = body(mount.image_up_frd);
      let views = [{direction, up}];
      if ((mount.projection??spec.projection) === 'equidistant') {
        const right = C.Cartesian3.cross(direction, up, new C.Cartesian3());
        const optical = ([r, u, d]) => new C.Cartesian3(right.x*r + up.x*u + direction.x*d,
          right.y*r + up.y*u + direction.y*d, right.z*r + up.z*u + direction.z*d);
        views = FISHEYE_QUADRANTS.map(q => ({direction: optical(q.direction), up: optical(q.up), quadrant: q}));
      }
      return {offset: body(mount.offset_frd_m), views, fov:mount.hfov_deg??spec.hfov_deg};
    });
    this.canvas = canvas;
    canvas.width = 2 * spec.width_px;
    canvas.height = Math.ceil(mounts.length/2) * spec.height_px;
    if (this.mounts.some(m=>m.views.length>1)) this.fisheye = new FisheyeAtlas(canvas, spec);
    else this.context = canvas.getContext('2d', {alpha: false});
    viewer.resolutionScale = 1;
    viewer.scene.screenSpaceCameraController.enableCollisionDetection = false;
  }

  async capture(frame, beforeRender, maxJpegBytes = Infinity) {
    const {C, viewer, spec} = this;
    viewer.resize();
    const vector = value => C.Matrix4.multiplyByPointAsVector(frame, value, new C.Cartesian3());
    for (const [i, mount] of this.mounts.entries()) {
      viewer.camera.frustum.fov = C.Math.toRadians(mount.views[0].quadrant ? SUBVIEW_FOV : mount.fov);
      const destination = C.Matrix4.multiplyByPoint(frame, mount.offset, new C.Cartesian3());
      for (const view of mount.views) {
        viewer.camera.setView({destination, orientation: {direction: vector(view.direction), up: vector(view.up)}});
        beforeRender();
        viewer.render();
        if (this.fisheye) this.fisheye.draw(viewer.canvas, i, view.quadrant);
        else this.context.drawImage(viewer.canvas, (i % 2) * spec.width_px, Math.floor(i / 2) * spec.height_px,
          spec.width_px, spec.height_px);
      }
    }
    const encode = quality => new Promise((resolve, reject) => this.canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('Camera JPEG encoding failed'));
    }, 'image/jpeg', quality));
    // Very dense textures can exceed the transport budget. Retain every sensor pixel.
    for (const quality of this.fisheye ? [.97, .94, .90] : [.85, .80, .75]) {
      const jpeg = await encode(quality);
      if (jpeg.size <= maxJpegBytes) return jpeg;
    }
    throw new Error('Camera image exceeds transport capacity');
  }

  destroy() { this.fisheye?.destroy(); }
}
