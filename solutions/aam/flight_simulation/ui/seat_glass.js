// What of the outer shell of an aircraft model is seen from the seat. From outside nothing changes.
// - A window is two skins: a dark tinted one that faces out and a light one that faces the cabin. Cesium draws translucent faces
//   from both sides, so the dark skin lay over the whole view: a skin of glass is drawn from its own side only.
// - The shell itself is lacquered on both sides. Its inner side mirrored the ground of the sky's light and stood around the nose
//   as an olive hood: from the seat it is a matt dark grey lining, like the frame of a window.
// - The lamp in the nose reaches through the shell: its housing is left out. No light in a cabin shines at its full.
// - At night (`seatNight`) the cabin is dark but for its own light. The map lights a model with the sky of noon at every hour,
//   so the posts and the ceiling glowed; in the flight room, where the sky does go down, only the displays were left to read.
//   What stays is the light of the panel itself: its lettering, the floods baked on the panel and the consoles (COLOR_1, one
//   minus the light; a part without it reads as unlit) and a trace of cabin light, all on the panel's one brightness knob
//   (applyPanelState in kp2_optics.js).
// - By day the flight room lights a model with the real sky, and nothing of what the floor and the walls throw back: the ceilings
//   came out nearly black (2026-12-29). `u_seatBounce` gives that light, most of it to what faces down. The map needs none.
const UNIFORM = 'u_seat', PANEL = 'u_seatPanel', BOUNCE = 'u_seatBounce';
const clearSeatGlass = `
void seatNight(FragmentInput fsInput, inout czm_modelMaterial material) {
    float day = czm_luminance(czm_lightColorHdr) * .5;
    float night = 1. - smoothstep(.3, .62, day);
    // A pane from its own side: a trace of the cabin on it by day, nothing by night.
    if (material.alpha < .99 && material.roughness < .3) {
        material.alpha *= .45;
        material.diffuse *= 1. - night;
        material.specular *= 1. - .97 * night;
        return;
    }
    if (u_seatBounce > 0.) {
        vec3 up = normalize((czm_view * vec4(normalize(fsInput.attributes.positionWC), 0.)).xyz);
        float down = .5 - .5 * dot(normalize(material.normalEC), up);
        material.emissive += material.diffuse * mix(vec3(.10, .095, .085), vec3(.46, .44, .40), smoothstep(.25, .95, down))
            * u_seatBounce * (1. - night) * (1. - smoothstep(3.5, 6., length(fsInput.attributes.positionEC)));
    }
    if (night <= 0.) return;
    vec3 base = material.diffuse, glow = material.emissive;
    float outside = smoothstep(3.5, 6., length(fsInput.attributes.positionEC));
    material.diffuse *= mix(1., mix(.035, .22, outside), night);
    material.specular *= mix(1., mix(.05, .3, outside), night);
    // Lettering is lit from behind; a strip that lights the cabin by day is turned down to a glimmer.
    float strip = smoothstep(.5, .6, min(glow.r, min(glow.g, glow.b)));
#ifdef USE_CLEARCOAT
    vec3 lettering = glow * .2;
#else
    // White lettering only: the red and amber of a lens that is out keep the glow they are painted with.
    float white = smoothstep(.3, .6, min(glow.r, min(glow.g, glow.b)) / max(max(glow.r, max(glow.g, glow.b)), .001));
    vec3 lettering = min(glow * mix(vec3(1.), vec3(6.4, 7.4, 6.4), white), vec3(.8)) * u_seatPanel;
#endif
    // Painted red and amber (a lens that is out, a switch guard) must not look lit.
    float peak = max(base.r, max(base.g, base.b));
    base *= 1. - .72 * smoothstep(.75, .95, 1. - min(base.r, min(base.g, base.b)) / max(peak, .001));
    vec3 floods = 1. - fsInput.attributes.color_1.rgb;
    vec3 lit = mix(lettering, glow * .22, strip) + base * (floods * 1.5 + vec3(.040, .038, .035)) * u_seatPanel;
    material.emissive = mix(glow, mix(lit, glow, outside), night);
}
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
    seatNight(fsInput, material);
}`;

export const seatGlassUniforms = C => ({[UNIFORM]: {type: C.UniformType.FLOAT, value: 0},
  [PANEL]: {type: C.UniformType.FLOAT, value: 1}, [BOUNCE]: {type: C.UniformType.FLOAT, value: 0}});

// An aircraft whose rotors bring a shader of their own keeps it: the glass is looked at before that shader changes an alpha.
export const withSeatGlass = shader => `${clearSeatGlass}
#define AERODT_IN_SEAT (${UNIFORM} > .5)
${shader.replaceAll('void fragmentMain(', 'void aircraftFragment(')}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    clearSeatGlass(fsInput, material);
    aircraftFragment(fsInput, material);
}`;

export const seatGlassShader = C => new C.CustomShader({uniforms: seatGlassUniforms(C), fragmentShaderText: `${clearSeatGlass}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    clearSeatGlass(fsInput, material);
}`});

// `inside`: somebody looks out of the seat. `bounce`: how much light the cabin itself throws back by day (0 to 1). A shader without the window skins (KP-2A clears its own glass) is left alone.
export function lookThroughGlass(shader, inside, bounce = 0) {
  if (!shader?.uniforms?.[UNIFORM]) return;
  shader.setUniform(UNIFORM, inside ? 1 : 0);
  shader.setUniform(BOUNCE, inside ? bounce : 0);
}
