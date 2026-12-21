// The photo buildings of a place set on the ground the map draws (2026-12-17, the drone field's 광화문광장 first).
// The map lifts the provider's buildings by one figure (building_streaming.js vworldBuildingLift: the geoid plus
// 3 m), and the bare-earth ground under them disagrees with the provider's own by a metre or two either way: round
// Gwanghwamun a median 1.9 m of air showed under the walls once the ground was AeroDT's own. A place may carry a
// small picture (project_support/tools/ground_tiles/building_fit.py) of how far the building standing at each point
// has to come down; the buildings' shader moves every vertex by it. The same picture marks where the provider's own
// tree models stand (they are not drawn there: AeroDT's trees, ground_trees.js, take their place) and the drawn
// ground's height for that test. Since 2026-12-17 the drone field keeps the V-World buildings where they are: its fit
// only hides the provider's trees (the building fit is parked, see ground_fit/index.json).
export const GROUND_FIT_ROOT = '/visual-assets/environment/ground_fit';
const PLACE = /^[a-z0-9_]{1,64}$/;

function valid(fit) {
  const numbers = [fit?.half_m, fit?.px_m, fit?.size, fit?.lift_m, fit?.shift?.offset, fit?.shift?.step,
    fit?.ground?.base, fit?.ground?.step, fit?.tree_above_m, ...(fit?.origin ?? [])];
  return fit?.schema_version === 1 && Array.isArray(fit.origin) && fit.origin.length === 2 && numbers.every(Number.isFinite)
    && fit.half_m > 0 && fit.shift.step > 0 && fit.ground.step > 0 && typeof fit.version === 'string' && fit.version
    && fit.image === 'fit.png';
}

// The place's fit, or null (most places have none: one small index says which do).
export async function loadGroundFit(place, {fetch = globalThis.fetch, signal} = {}) {
  if (typeof place !== 'string' || !PLACE.test(place)) return null;
  try {
    const index = await fetch(`${GROUND_FIT_ROOT}/index.json`, {cache: 'no-cache', signal});
    if (!index.ok || !(await index.json())?.places?.[place]) return null;
    const response = await fetch(`${GROUND_FIT_ROOT}/${place}/fit.json`, {cache: 'no-cache', signal});
    const fit = response.ok ? await response.json() : null;
    return valid(fit) ? {...fit, url: `${GROUND_FIT_ROOT}/${place}/fit.png?v=${encodeURIComponent(fit.version)}`} : null;
  } catch {
    return null;
  }
}

const GLSL_PLACE = `
vec2 groundFitUv(vec3 positionWC) {
  vec3 d = positionWC - u_fitOrigin;
  vec2 uv = vec2(dot(d, u_fitEast), dot(d, u_fitNorth)) / (2.0 * u_fitHalf) + 0.5;
  return vec2(uv.x, mix(uv.y, 1.0 - uv.y, u_fitFlip));
}
bool groundFitInside(vec2 uv) {
  return uv.x > 0.0 && uv.y > 0.0 && uv.x < 1.0 && uv.y < 1.0;
}
`;

// The shader parts and uniforms for one place's fit, with the lift the buildings were given (`lift`, metres).
// `flip` is 1 when the picture's first row reaches the shader as its top (north) row.
export function groundFitShader(C, fit, lift, {flip = 0} = {}) {
  const [longitude, latitude] = fit.origin;
  const origin = C.Cartesian3.fromDegrees(longitude, latitude, 0);
  const frame = C.Transforms.eastNorthUpToFixedFrame(origin);
  const column = i => new C.Cartesian3(frame[i * 4], frame[i * 4 + 1], frame[i * 4 + 2]);
  const uniforms = {
    u_fit: {type: C.UniformType.SAMPLER_2D, value: new C.TextureUniform({url: fit.url})},
    u_fitOrigin: {type: C.UniformType.VEC3, value: origin},
    u_fitEast: {type: C.UniformType.VEC3, value: column(0)},
    u_fitNorth: {type: C.UniformType.VEC3, value: column(1)},
    u_fitUp: {type: C.UniformType.VEC3, value: column(2)},
    u_fitHalf: {type: C.UniformType.FLOAT, value: fit.half_m},
    u_fitFlip: {type: C.UniformType.FLOAT, value: flip},
    // The picture was made for one lift; a building lifted otherwise comes down by the difference as well.
    u_fitLiftDelta: {type: C.UniformType.FLOAT, value: Number.isFinite(lift) ? fit.lift_m - lift : 0},
  };
  const {offset, step} = fit.shift, ground = fit.ground;
  const vertexShaderText = `${GLSL_PLACE}
void vertexMain(VertexInput vsInput, inout czm_modelVertexOutput vsOutput) {
  vec3 world = (czm_model * vec4(vsOutput.positionMC, 1.0)).xyz;
  vec2 uv = groundFitUv(world);
  if (!groundFitInside(uv)) return;
  float shift = texture(u_fit, uv).r * ${(255 * step).toFixed(6)} - ${offset.toFixed(4)} + u_fitLiftDelta;
  vsOutput.positionMC += (czm_inverseModel * vec4(u_fitUp * shift, 0.0)).xyz;
}
`;
  // Height above the ellipsoid near the place: along the origin's vertical, plus the fall of the tangent plane.
  const fragmentText = `${GLSL_PLACE}
bool groundFitHidden(vec3 positionWC) {
  vec2 uv = groundFitUv(positionWC);
  if (!groundFitInside(uv)) return false;
  vec4 fit = texture(u_fit, uv);
  if (fit.g < 0.5) return false;
  vec3 d = positionWC - u_fitOrigin;
  float up = dot(d, u_fitUp);
  float across = length(d - u_fitUp * up);
  float height = up + across * across / 12742000.0;
  return height > fit.b * ${(255 * ground.step).toFixed(6)} + ${ground.base.toFixed(4)} + ${fit.tree_above_m.toFixed(4)};
}
`;
  // A fit made only to hide the provider's trees (`shift_buildings: false`) leaves every building where the map puts it.
  return {uniforms, vertexShaderText: fit.shift_buildings === false ? null : vertexShaderText, fragmentText,
    hide: '    if (groundFitHidden(fsInput.attributes.positionWC)) discard;'};
}
