import {panelSurfaces, screenCorners} from './cockpit_projection.js';

// The glass faces of a cockpit record and the cabin's own light in the pilot seat. The displays
// themselves and their switches are drawn by the one cockpit every AAM flight shares
// (solutions/aam/integrated_operations/ui/cockpit), in the drone flight room as on the map; nothing
// is painted onto the glass here any more (2026-12-17).

// Pixels of each display in one instrument picture, in canvas coordinates (Y down): the layout
// the flight room's instrument window paints to (vdt_panel_displays.js).
export const DISPLAY_ATLAS = Object.freeze({
  pfd: [2, 2, 496, 388], nav: [502, 2, 496, 388],
  system: [1002, 2, 496, 388], console: [2, 394, 1048, 205], standby: [1054, 394, 310, 290],
});
const WIDTH = 1500, HEIGHT = 692;

// The authored glass of each display as one mesh, in the airframe's frame at `scale`.
export function displayMesh(profile, scale) {
  const positions = [], normals = [], uv = [], indices = [];
  for (const surface of panelSurfaces(profile)) {
    if (!Object.hasOwn(DISPLAY_ATLAS, surface?.id)) continue;
    const rect = DISPLAY_ATLAS[surface.id], corners = screenCorners(surface);
    if (!corners) continue;
    const [x, y, w, h] = rect, base = positions.length / 3;
    const [a, b, c] = surface.right ?? [0, 0, 1], [d, e, f] = surface.up ?? [0, 1, 0];
    const normal = [b*f-c*e, c*d-a*f, a*e-b*d];
    // New records can place the emissive layer directly over the glass. Older records
    // locate the mounting plane behind the glass and need the original clearance.
    const offset = Number.isFinite(surface.overlay_offset) ? surface.overlay_offset : .0018;
    for (const corner of corners) {
      const [px, py, pz] = corner.map((v, i) => (v + offset * normal[i]) * scale);
      positions.push(px, -pz, py);
      normals.push(normal[0], -normal[2], normal[1]);
    }
    uv.push(x/WIDTH, 1-y/HEIGHT, (x+w)/WIDTH, 1-y/HEIGHT,
      (x+w)/WIDTH, 1-(y+h)/HEIGHT, x/WIDTH, 1-(y+h)/HEIGHT);
    indices.push(base, base+2, base+1, base, base+3, base+2);
  }
  return {positions, normals, uv, indices};
}

// Fixed cabin lights, baked on the interior by kp2a_interior_finish.py. Geometry
// without the second colour set (including glass and the exterior) defaults to white.
export const cabinLightFunction = `
void applyCabinLight(FragmentInput fsInput, inout czm_modelMaterial material, float intensity) {
    material.emissive += material.diffuse * (2.0 * intensity * (1.0 - fsInput.attributes.color_1.rgb));
}`;
const cabinFragment = `${cabinLightFunction}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    applyCabinLight(fsInput, material, 1.0);
}`;

// The cabin's baked light while the pilot is in the seat. A combined aircraft shader keeps its
// rotor exposure and takes the light as a uniform; a plain airframe is lent a light shader and
// given its own back on leaving. A rig that owns its shader for the whole flight (`keepShader`)
// is left alone.
export class CabinLight {
  constructor(C, airframeShader = null) {
    this.C = C;
    this.airframeShader = airframeShader;
    this.keepShader = false;
    this.graphics = null;
    this.level = null;
  }

  // Every frame in the seat. `brightness` (0..1) follows the cockpit's panel lighting knob.
  update(graphics, brightness = 1) {
    if (this.graphics && this.level === brightness) return;
    if (this.airframeShader) this.airframeShader.setUniform('u_cabinLight', brightness);
    else if (!this.graphics && !this.keepShader) {
      this.light ??= new this.C.CustomShader({fragmentShaderText: cabinFragment});
      this.exteriorShader = graphics.customShader;
      graphics.customShader = this.light;
    }
    this.graphics = graphics;
    this.level = brightness;
  }

  hide() {
    if (!this.graphics) return;
    if (this.airframeShader) this.airframeShader.setUniform('u_cabinLight', 0);
    else if (!this.keepShader) this.graphics.customShader = this.exteriorShader;
    this.graphics = null;
    this.level = null;
  }

  destroy() {
    this.hide();
    this.light?.destroy();
  }
}
