import {skyVector} from './kp2_optics.js';

// How a vertiport takes the light.
//
// Cesium shades a plain primitive from the camera: whatever faces you is
// bright, wherever the sun is. That is why a building drawn that way looks the
// same from every side and at every hour, and why its glass is a patch of blue
// paint. While the map is showing its realistic look it owns one directional
// light -- the sun of the hour that was chosen -- and everything here is
// shaded from that instead: a face turned to the sun is lit by it, a face
// turned away is left with the sky above it and the ground below, and glass
// mirrors the sky it faces, more the more it is looked along.
//
// Presentation only, and only while that light is on. In the plain look the
// same parts are drawn the way they always were.

// The light itself, shared by every shader below. Directions are in eye
// coordinates: `n` the surface, `up` away from the ground, `sun` towards the
// light. The shares are chosen so a deck at noon comes out about as bright as
// the camera light made it, and a wall in shade a little over half of that.
export const SUN_SHADING = `
// How strong the light is, from none to a clear noon. The look dims its one
// light for cloud and for night. Under cloud the light comes from the whole sky and casts
// little, and at night there is little of it at all.
float aerodtPower() {
  return clamp(max(max(czm_lightColorHdr.r, czm_lightColorHdr.g), czm_lightColorHdr.b) * 0.5, 0.0, 1.0);
}
vec3 aerodtSunLit(vec3 albedo, vec3 n, vec3 up, vec3 sun) {
  float power = aerodtPower();
  float direct = smoothstep(0.55, 1.0, power) * smoothstep(-0.06, 0.10, dot(sun, up));
  float facing = max(dot(n, sun), 0.0) * direct;
  float skyward = dot(n, up) * 0.5 + 0.5;
  vec3 ambient = mix(vec3(0.52, 0.51, 0.49), vec3(0.70, 0.73, 0.78), skyward)
    * mix(0.60, 1.0, smoothstep(0.30, 0.75, power)) * mix(1.10, 1.0, direct);
  return albedo * (ambient + facing * 0.56 * czm_lightColor);
}
vec3 aerodtSky(vec3 direction, vec3 up, vec3 sun) {
  float lift = dot(direction, up);
  float day = mix(0.16, 1.0, smoothstep(0.30, 0.80, aerodtPower()));
  vec3 sky = mix(vec3(0.80, 0.86, 0.92), vec3(0.36, 0.55, 0.83), smoothstep(0.0, 0.75, lift));
  vec3 ground = vec3(0.27, 0.30, 0.29);
  return mix(ground, sky, smoothstep(-0.12, 0.06, lift)) * day * mix(vec3(1.0), czm_lightColor, 0.45);
}
vec3 aerodtGlass(vec3 body, vec3 n, vec3 toEye, vec3 up, vec3 sun) {
  vec3 mirrored = reflect(-toEye, n);
  float fresnel = 0.20 + 0.80 * pow(1.0 - max(dot(n, toEye), 0.0), 3.0);
  float glint = pow(max(dot(mirrored, sun), 0.0), 96.0) * smoothstep(0.55, 1.0, aerodtPower())
    * smoothstep(-0.06, 0.10, dot(sun, up));
  return mix(body, aerodtSky(mirrored, up, sun), fresnel) + glint * czm_lightColor;
}
`;

// Whether the scene is lit by a sun somebody chose. The realistic look puts a
// directional light on the scene and takes it away again; anything else is
// Cesium's own light, which follows the clock and is not a picture of the day.
export function sunLit(C, scene) {
  return Boolean(C?.DirectionalLight && scene?.light instanceof C.DirectionalLight);
}

// A colour instance whose alpha is this is glass. The opaque pass never blends,
// so the alpha of an opaque building is free to carry it, and the building
// stays one primitive instead of one per material.
export const GLASS_ALPHA = 0.5;
export const LIGHT_ALPHA = 0.875;

// The same scene-owned vector as the apron and the aircraft. A viewer
// without an active atmosphere starts dry in daylight.
export function surfaceWeather(C, scene) {
  return C.Cartesian4 ? skyVector(C, scene) : {x:1, y:0, z:0, w:0};
}

const BUILDING_FINISH = `
float vpLampLevel(vec4 climate) {
  return clamp(1. - smoothstep(.12,.73,climate.x) + .16*(climate.y+climate.z),0.,1.);
}
// Use the geometric normal for this pass. Only the tops of ledges
// accumulate snow. Vertical curtain walls keep their reflections.
vec3 vpSurface(vec3 c, vec3 n, vec3 up, vec3 toEye, float glass, vec4 climate) {
  float top=smoothstep(.64,.94,dot(n,up));
  float film=climate.y*(.18+.82*top);
  float fresnel=pow(1.-clamp(abs(dot(n,toEye)),0.,1.),3.);
  c*=1.-film*.23*(1.-glass);
  c+=vec3(.52,.62,.70)*(.12+.88*climate.x)*climate.y*(.02+.22*fresnel)*max(glass,top);
  return mix(c,vec3(.84,.89,.94)*(.27+.73*climate.x),climate.z*top*.86);
}
`;

// The fragment shader of a building's colour geometry, in the shape Cesium's
// per-instance colour appearance expects. `lit` shades from the sun; without
// it this is Cesium's own lighting, kept so the glass marker never reaches the
// frame as transparency. `sheer` is the see-through tier: a net or a pane,
// which closes up and takes the sky as it is looked along.
export function structureFragment({lit = false, sheer = false} = {}) {
  const head = `
in vec3 v_positionEC;
in vec3 v_normalEC;
in vec4 v_color;
void main() {
  vec3 toEye = normalize(-v_positionEC);
  vec3 n = normalize(v_normalEC);
#ifdef FACE_FORWARD
  n = faceforward(n, vec3(0.0, 0.0, 1.0), -n);
#endif
  vec4 color = czm_gammaCorrect(v_color);
`;
  if (!lit) {
    return `${head}
  czm_materialInput materialInput;
  materialInput.normalEC = n;
  materialInput.positionToEyeEC = -v_positionEC;
  czm_material material = czm_getDefaultMaterial(materialInput);
  material.diffuse = color.rgb;
  material.alpha = ${sheer ? 'color.a' : '1.0'};
  out_FragColor = czm_phong(toEye, material, czm_lightDirectionEC);
}`;
  }
  const body = sheer ? `
  float graze = pow(1.0 - abs(dot(n, toEye)), 3.0);
  out_FragColor = vec4(mix(shaded, aerodtSky(reflect(-toEye, n), up, sun), graze * 0.55),
    mix(color.a, min(1.0, color.a + 0.42), graze));` : `
  float glass = 1.0 - step(0.75, color.a);
  // Put the depth and ceiling reflections behind the glass. The local
  // frame keeps the reveals and the highlights attached on a camera turn.
  float lights=vpLampLevel(u_vpClimate);
  if(glass>.5) {
    vec3 local=(czm_inverseModelView*vec4(v_positionEC,1.)).xyz;
    float lightWell=.64+.17*sin(.45*local.x+.29*local.y)+.13*sin(local.z*1.7);
    float horizon=smoothstep(-.12,.16,dot(reflect(-toEye,n),up));
    shaded*=.76+.24*lightWell;
    shaded+=vec3(.22,.28,.32)*horizon*u_vpClimate.x;
    shaded+=vec3(.90,.67,.42)*lights*(.12+.43*lightWell);
  }
  out_FragColor = vec4(mix(shaded, aerodtGlass(shaded, n, toEye, up, sun), glass), 1.0);
  out_FragColor.rgb=vpSurface(out_FragColor.rgb,n,up,toEye,glass,u_vpClimate);
  if(abs(color.a-.875)<.025)out_FragColor.rgb=mix(shaded,color.rgb*1.42,lights);`;
  // The model frame of a building stands on the ground: its z is up.
  return `${SUN_SHADING}${sheer ? '' : BUILDING_FINISH + 'uniform vec4 u_vpClimate;\n'}${head}
  vec3 up = normalize(czm_normal * vec3(0.0, 0.0, 1.0));
  vec3 sun = normalize(czm_lightDirectionEC);
  vec3 shaded = aerodtSunLit(color.rgb, n, up, sun);${body}
}`;
}

// A painted surface that takes the same light: the walls and the deck, which
// are pictures on entity geometry. The picture's own alpha says where it is
// glass (the painter leaves glazing half-transparent and everything else
// solid), so one texture carries both what the wall looks like and what it is.
export const LIT_IMAGE = 'AeroDTLitImage';
const LIT_IMAGE_SOURCE = `${SUN_SHADING}${BUILDING_FINISH}
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  vec4 texel = texture(image, fract(repeat * materialInput.st));
  vec3 albedo = czm_gammaCorrect(texel.rgb);
  material.alpha = 1.0;
  if (lit < 0.5) {
    material.diffuse = albedo;
    return material;
  }
  vec3 n = normalize(materialInput.normalEC);
  vec3 toEye = normalize(materialInput.positionToEyeEC);
  vec3 upEC = normalize(czm_viewRotation * up);
  vec3 sun = normalize(czm_lightDirectionEC);
  vec3 shaded = aerodtSunLit(albedo, n, upEC, sun);
  float glass = clamp((1.0 - texel.a) * 2.0, 0.0, 1.0);
  // Handed over as light the surface gives off, with nothing left for the
  // camera light to add: the appearance this is drawn through adds its own
  // shading to whatever is left in diffuse.
  material.diffuse = vec3(0.0);
  material.emission = mix(shaded, aerodtGlass(shaded, n, toEye, upEC, sun), glass);
  if (glass > .01) {
    float occupied=1.-smoothstep(.27,.48,texel.a);
    float fixture=1.-smoothstep(.13,.245,texel.a);
    float windowLight=vpLampLevel(vpClimate)*(.48*occupied+.44*fixture);
    material.emission+=vec3(1.,.765,.515)*windowLight*(1.-.75*pow(1.-abs(dot(n,toEye)),3.));
    material.emission=vpSurface(material.emission,n,upEC,toEye,glass,vpClimate);
  }
  return material;
}`;

const registered = new WeakSet();
// Whether this Cesium can carry the material, registering it the first time.
export function litImageReady(C) {
  const cache = C?.Material?._materialCache;
  if (!cache?.addMaterial || !C.Event || !C.Cartesian2 || !C.Cartesian3) return false;
  if (!registered.has(cache)) {
    cache.addMaterial(LIT_IMAGE, {
      fabric: {type: LIT_IMAGE, uniforms: {image: C.Material.DefaultImageId, repeat: new C.Cartesian2(1, 1),
        up: new C.Cartesian3(0, 0, 1), lit: 0, vpClimate: surfaceWeather(C)}, source: LIT_IMAGE_SOURCE},
      translucent: false,
    });
    registered.add(cache);
  }
  return true;
}

// The material of one painted surface. `up` is away from the ground where the
// surface stands, in world coordinates; `lit()` answers each frame whether
// the sun is the scene's light, so a change of look is a uniform, not a rebuild.
export class LitImageMaterialProperty {
  constructor(C, {image, repeat, up, lit = () => true, scene}) {
    this.image = image; this.repeat = repeat ?? new C.Cartesian2(1, 1); this.up = up; this.lit = lit;
    this.weather = surfaceWeather(C, scene);
    this.definitionChanged = new C.Event();
  }
  get isConstant() {return false;}
  getType() {return LIT_IMAGE;}
  getValue(time, result = {}) {
    result.image = this.image; result.repeat = this.repeat; result.up = this.up; result.lit = this.lit() ? 1 : 0;
    result.vpClimate = this.weather;
    return result;
  }
  equals(other) {return this === other;}
}
