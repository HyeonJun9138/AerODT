// GPS 끊김 시험 on the reality view's map (visual_fix_link.js): where the down lens's pictures put the aircraft, as a
// soft ring on the ground as wide as the filter is spread, a bead at its centre, and over it how far that is from
// where the aircraft truly is. The ring stands where the map draws the aircraft's own ground mark (drone_flight_ribbon.js
// GroundMark), moved by the estimate's offset from the truth at the same exposure: the map's own smoothing and lead
// do not show as error. Amber against the aircraft's teal marks, in the map's day and night and over a photograph.
import * as T from 'three';

const MARKS = 1; // drone_street_scene.js: the layer of the marks, also drawn over a photograph
const palettes = {
  light: {stroke: 0xb85c00, glow: 0xf29b38, shade: 0},
  dark: {stroke: 0xffb04d, glow: 0xffc980, shade: 0},
  photo: {stroke: 0xffbd5c, glow: 0xffdca3, shade: .42},
};
// The ring is never narrower than this many of the map's mark sizes (metres at the closest view): a filter sure to a
// few centimetres is still a ring round the bead, not a dot.
const LEAST_RADIUS = 1.15;

export class VisualFixMark extends T.Mesh {
  constructor() {
    const uniforms = {stroke: {value: new T.Color()}, glow: {value: new T.Color()}, shade: {value: 0},
      line: {value: .06}, bead: {value: .12}};
    super(new T.PlaneGeometry(3.2, 3.2).rotateX(-Math.PI / 2), new T.ShaderMaterial({uniforms, transparent: true,
      depthWrite: false, depthTest: false, side: T.DoubleSide, toneMapped: false,
      vertexShader: `varying vec2 place;
        void main(){place=position.xz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
      fragmentShader: `varying vec2 place;uniform vec3 stroke,glow;uniform float shade,line,bead;
        void main(){
          float r=length(place);
          float ring=smoothstep(1.0-line*1.7,1.0-line*.45,r)*(1.0-smoothstep(1.0+line*.45,1.0+line*1.7,r));
          float inside=(1.0-smoothstep(.0,1.0,r))*.16+exp(-r*r*3.0)*.1;
          float halo=smoothstep(.92,1.0,r)*(1.0-smoothstep(1.0,1.45,r))*.22;
          float centre=1.0-smoothstep(bead*.7,bead,r);
          float mark=max(ring,centre);
          float alpha=max(mark*.95,max(inside,halo));
          vec3 colour=mix(glow,stroke,mark);
          float under=smoothstep(.86,1.0-line,r)*(1.0-smoothstep(1.0+line,1.28,r))*shade*(1.0-alpha);
          gl_FragColor=vec4((colour*alpha+vec3(.09,.05,.0)*under)/max(alpha+under,.0001),alpha+under);
          #include <colorspace_fragment>
        }`}));
    this.uniforms = uniforms;this.frustumCulled = false;this.renderOrder = -.55;this.visible = false;
    this.layers.set(MARKS);this.size = 1;this.spread = 0;this.offset = [0, 0];this.anchor = null;this.camera = null;
    this.setTheme('light');
    const at = new T.Vector3();
    // Placed as it is drawn, where the aircraft's ground mark is drawn in the same picture.
    this.onBeforeRender = (renderer, scene, camera) => {
      const pad = this.anchor;
      if (!pad || !this.parent) return;
      this.position.set(pad.position.x + this.offset[1], .16, pad.position.z - this.offset[0]);
      const radius = Math.max(this.spread, LEAST_RADIUS * this.size);
      this.scale.setScalar(radius);
      // The ring's line and the bead keep their width on the map, whatever the ring's radius.
      this.uniforms.line.value = .075 * this.size / radius;this.uniforms.bead.value = .26 * this.size / radius;
      this.updateMatrix();this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
      if (this.tag && camera === this.camera) {
        const box = this.tag.parentElement, w = box?.clientWidth ?? 0, h = box?.clientHeight ?? 0;
        at.setFromMatrixPosition(this.matrixWorld).project(camera);
        const x = (at.x + 1) * w / 2, y = (1 - at.y) * h / 2, inside = at.z > -1 && at.z < 1 && x > 4 && x < w - 4 && y > 8 && y < h - 4;
        this.tag.style.visibility = inside ? '' : 'hidden';
        if (inside) {
          const tw = this.tag.offsetWidth, th = this.tag.offsetHeight;
          this.tag.style.transform = 'translate(' + Math.round(Math.max(4, Math.min(w - tw - 4, x - tw / 2))) + 'px,' +
            Math.round(Math.min(h - th - 4, y + 10)) + 'px)';
        }
      }
    };
  }
  setTheme(ground) {
    const colours = palettes[ground] ?? palettes.light;
    this.uniforms.stroke.value.setHex(colours.stroke);this.uniforms.glow.value.setHex(colours.glow);
    this.uniforms.shade.value = colours.shade;
  }
  setSize(size) {this.size = size;}
  // `fix`: visual_fix_link.js shown() with a result in it; `anchor`: the aircraft's ground mark on the map.
  show(fix, anchor) {
    this.anchor = anchor;
    const placed = Boolean(fix && anchor && Array.isArray(fix.offset_m) && fix.offset_m.every(Number.isFinite));
    this.visible = placed;
    if (!placed) return;
    this.offset = fix.offset_m;this.spread = Number.isFinite(fix.spread_m) ? fix.spread_m : 0;
  }
  dispose() {this.geometry.dispose();this.material.dispose();this.tag?.remove();}
}
