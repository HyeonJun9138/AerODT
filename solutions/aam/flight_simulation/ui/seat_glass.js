// What of the outer shell of an aircraft model is seen from the seat. From outside nothing changes.
// - A window is two skins: a dark tinted one that faces out and a light one that faces the cabin. Cesium draws translucent faces
//   from both sides, so the dark skin lay over the whole view: a skin of glass is drawn from its own side only.
// - The shell itself is lacquered on both sides. Its inner side mirrored the ground of the sky's light and stood around the nose
//   as an olive hood: from the seat it is a matt dark grey lining, like the frame of a window.
// - The lamp in the nose reaches through the shell: its housing is left out. No light in a cabin shines at its full.
const UNIFORM = 'u_seat';
const clearSeatGlass = `
void clearSeatGlass(FragmentInput fsInput, inout czm_modelMaterial material) {
    if (${UNIFORM} < .5) return;
    if (material.alpha < .99 && !gl_FrontFacing) discard;
#ifdef USE_CLEARCOAT
    if (!gl_FrontFacing) {
        // Hardly any light but the blue of the sky gets there, so its grey is given, and is as bright as the day.
        float day = clamp(czm_luminance(czm_lightColorHdr) * .5, .1, 1.);
        material.diffuse = vec3(.02);
        material.emissive = vec3(.03, .033, .036) * day;
        material.specular = vec3(.01);
        material.roughness = 1.;
        material.clearcoatFactor = 0.;
    }
#else
    float eye_m = length(fsInput.attributes.positionEC);
    if (max(material.emissive.r, material.emissive.g) > .99 && eye_m > 1.5 && eye_m < 3.) discard;
#endif
}`;

export const seatGlassUniforms = C => ({[UNIFORM]: {type: C.UniformType.FLOAT, value: 0}});

// An aircraft whose rotors bring a shader of their own keeps it: the glass is looked at before that shader changes an alpha.
export const withSeatGlass = shader => `${clearSeatGlass}
${shader.replaceAll('void fragmentMain(', 'void aircraftFragment(')}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    clearSeatGlass(fsInput, material);
    aircraftFragment(fsInput, material);
}`;

export const seatGlassShader = C => new C.CustomShader({uniforms: seatGlassUniforms(C), fragmentShaderText: `${clearSeatGlass}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    clearSeatGlass(fsInput, material);
}`});

// `inside`: somebody looks out of the seat. A shader without the window skins (KP-2A clears its own glass) is left alone.
export function lookThroughGlass(shader, inside) {
  if (shader?.uniforms?.[UNIFORM]) shader.setUniform(UNIFORM, inside ? 1 : 0);
}
