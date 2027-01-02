import {SnowCover, snowSurface} from './aircraft_snow.js';

// A scene has one weather sample even when a close rig replaces its distant shell.
// Keep it separate from u_kp2Sky, whose fourth component clocks the wiper and lamps.
const scenes = new WeakMap();
function surface(C, scene) {
  let state = scene && scenes.get(scene);
  if (!state) {
    state = {value: new C.Cartesian4(1, 0, 0, 0)};
    if (scene) scenes.set(scene, state);
  }
  return state;
}

export function setAircraftWeather(C, scene, sky, overcast) {
  const v = surface(C, scene).value;
  v.x = sky.x; v.y = sky.y; v.z = sky.z;
  v.w = Number.isFinite(overcast) ? Math.max(0, Math.min(1, overcast)) : 0;
}

export function aircraftWeatherUniforms(C, scene) {
  return {u_aircraftWeather: {type: C.UniformType.VEC4, value: surface(C, scene).value},
    u_snowCover: {type: C.UniformType.VEC4, value: new C.Cartesian4(0,0,0,0)}};
}

// A narrow clearcoat highlight on a curved surface can fit between pixels.
// Widen its lobe only where the normal changes quickly. Keep the authored
// reflection on flat paint and the two faces of the laminate independent.
const aircraftClearcoat = `
void aircraftClearcoatFilter(inout czm_modelMaterial m, float spread, float wet, float powder) {
#ifdef USE_CLEARCOAT
    float gloss = m.clearcoatRoughness;
    float sky = u_aircraftWeather.w;
    float width = sqrt(gloss * gloss + spread);
    m.clearcoatRoughness = min(1., mix(width, max(.12, width), sky * .24) + .18 * powder);
    m.clearcoatFactor = mix(m.clearcoatFactor, 1., .16 * wet) * (1. - .68 * powder);
#endif
}
`;

// Linear PBR inputs, in the frame's own light. Both renderers keep their native lighting and alpha.
const weatherFilm = `
void aircraftFilm(inout vec3 paint, inout vec3 specular, inout float roughness, bool glass,
                  float film, float powder, vec4 weather) {
    float cloud = weather.w;
    if (glass) {
        roughness = mix(roughness, .16, .42 * film + .18 * cloud);
        specular *= 1. - .16 * cloud;
        return;
    }
    float wet = film * (1. - powder);
    roughness = mix(roughness, min(roughness, .21), .46 * wet);
    roughness = mix(roughness, .84, .94 * powder);
    specular *= (1. - .14 * cloud) * (1. - .78 * powder);
    paint *= 1. - .073 * wet;
    paint = mix(paint, vec3(.78, .84, .90) * (.20 + .80 * weather.x), .94 * powder);
}
`;

// An articulated cabin has clearcoat on exterior paint, not on its seats or displays.
// A compact exterior or a small drone can have a single PBR atlas and no clearcoat.
// Never change opacity, blade exposure, unlit lamps or the depth-only shadow pass.
export function withAircraftFinish(source = plain, {shell = false, blades = true} = {}) {
  return `
#ifndef SHADOW_MAP
${aircraftClearcoat}
${snowSurface}
${weatherFilm}
void aircraftSurface(FragmentInput fsInput, inout czm_modelMaterial m) {
    float spread = 0.;
#ifdef USE_CLEARCOAT
    // Derivatives must run before any discard or fragment-dependent branch.
    vec3 delta = fwidth(m.clearcoatNormal);
    spread = min(.016, .12 * dot(delta, delta));
#endif
#ifdef AERODT_IN_SEAT
    if (AERODT_IN_SEAT) return;
#endif
    ${blades ? 'if (fsInput.attributes.texCoord_1.x >= 2.) return;' : ''}
    bool glass = m.alpha < .995 && m.roughness < .19;
    if (!gl_FrontFacing || (m.alpha < .995 && !glass) || any(greaterThan(m.emissive, vec3(.01)))) return;
    ${shell ? '' : `#ifndef USE_CLEARCOAT
    if (!glass) return;
#endif`}
    float rain = u_aircraftWeather.y, snow = u_aircraftWeather.z;
    float cloud = u_aircraftWeather.w;
    float film = min(1., rain + .09 * snow + u_snowCover.w);
    float powder = 0.;
    if (u_snowCover.x + u_snowCover.y > 0. && !glass) {
        vec3 up = czm_viewRotation * normalize(czm_viewerPositionWC);
        powder = settledSnow(fsInput.attributes.positionMC, dot(m.normalEC, up), u_snowCover);
    }
    aircraftClearcoatFilter(m, spread, film, powder);
    if (film + cloud + powder == 0.) return;
    aircraftFilm(m.diffuse, m.specular, m.roughness, glass, film, powder, u_aircraftWeather);
}
#endif
${source.replaceAll('void fragmentMain(', 'void aircraftBase(')}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
#ifndef SHADOW_MAP
    aircraftSurface(fsInput, material);
#endif
    aircraftBase(fsInput, material);
}`;
}

const plain = 'void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {}';

// Share source and compiled programs, but never a mutable coating between aircraft.
const exterior = withAircraftFinish(plain, {shell: true, blades: false});
export function plainAircraftShader(C, scene) {
  if (!scene || !C.CustomShader) return undefined;
  return new C.CustomShader({uniforms: aircraftWeatherUniforms(C, scene),
    fragmentShaderText: exterior});
}

// Cinema and the mission preview use Three. Attach once to the aircraft's own
// materials, before their first draw. A panoramic studio or a cutout is dry.
// Leave specialised windscreen, sweep and lamp programs in charge of their pixels.
const finishes = new WeakMap();
const skin = /paint|glaz|glass|windshield|livery|fuselage|exterior|fittings|metal|chrome|graphite composite|porcelain|airliner|drone (atlas|traffic)|global hawk|evtol_mat|hinge_section/i;
const protectedPart = /blade|propeller|sweep|rotor|cabin-facing|light|cockpit|liner_|^ck_|occupant|^premium_|logo|tyre/i;
function weatherMaterial(material, uniform, coating) {
  if (!material?.isMeshStandardMaterial || Object.hasOwn(material, 'onBeforeCompile')) return;
  const name = material.name ?? '';
  if (protectedPart.test(name) || (!(material.clearcoat > 0) && !skin.test(name))) return;
  material.onBeforeCompile = shader => {
    shader.uniforms.u_aircraftWeather = uniform;
    shader.uniforms.u_snowCover = coating;
    if (shader.vertexShader) shader.vertexShader = `varying vec3 v_aircraftMC;
${shader.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nv_aircraftMC = position;');
    shader.fragmentShader = `uniform vec4 u_aircraftWeather;
uniform vec4 u_snowCover;
varying vec3 v_aircraftMC;
${snowSurface}
${weatherFilm}
${shader.fragmentShader}`.replace('#include <lights_physical_fragment>', `
      #include <lights_physical_fragment>
      vec4 airSky = u_aircraftWeather;
      if (gl_FrontFacing && airSky.y + airSky.z + airSky.w + u_snowCover.x + u_snowCover.y + u_snowCover.w > 0.) {
          bool windowPane = diffuseColor.a < .995;
          float film = min(1., airSky.y + .09 * airSky.z + u_snowCover.w);
          float powder = windowPane ? 0. : settledSnow(v_aircraftMC, dot(normal, viewMatrix[1].xyz), u_snowCover);
          aircraftFilm(material.diffuseColor, material.specularColor, material.roughness, windowPane, film, powder, airSky);
          #ifdef USE_CLEARCOAT
              material.clearcoat = mix(material.clearcoat, 1., .16 * film) * (1. - .68 * powder);
              float width = material.clearcoatRoughness;
              material.clearcoatRoughness = min(1., mix(width, max(.12, width), airSky.w * .24) + .18 * powder);
          #endif
      }`);
  };
}

export function aircraftFinish(root, asset) {
  const cached = finishes.get(root);
  if (cached) return cached;
  const value = {x: 1, y: 0, z: 0, w: 0}, uniform = {value};
  const cover = new SnowCover(asset), layer = {x:0,y:0,z:0,w:0}, coating = {value:layer};
  root.traverse(node => {
    if (!node.isMesh) return;
    if (Array.isArray(node.material)) {
      for (const material of node.material) weatherMaterial(material, uniform, coating);
    } else weatherMaterial(node.material, uniform, coating);
  });
  const update = (air = {}, dt = 0, motion) => {
    const {rain = 0, snow = 0, overcast = 0, studio = false} = air;
    const x = layer.x, y = layer.y, water = layer.w;
    if (studio) layer.x = layer.y = layer.z = layer.w = 0;
    else {
      cover.step(dt, air, motion);
      cover.write(layer);
    }
    if (x === layer.x && y === layer.y && water === layer.w &&
        value.y === rain && value.z === snow && value.w === overcast) return false;
    value.y = rain; value.z = snow; value.w = overcast;
    return true;
  };
  update.cover = cover;
  finishes.set(root, update);
  return update;
}
