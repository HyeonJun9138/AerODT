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
// Coursed stone: the walls that carry a forecourt where the ground falls away.
export const STONE_ALPHA = 0.9375;
// Glass with nothing modelled behind it: a car's window, a stair's.
export const PANE_ALPHA = 0.625;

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

// What stands behind a pane, worked out in the pixel from where the look goes in: a floor, a ceiling with its lights, a
// back wall with its openings, columns, and people standing in a hall. No geometry and no picture, so a glazed storey
// a hundred metres long costs what a painted one did, and its rooms move against the frame as rooms do.
//
// `ray` is the look [along the wall, up, inwards], `at` where it meets the glass [metres along, metres over the floor],
// `room` [height, depth, width of one room or 0 for a hall, a number that is this place's own]. `day` is how much
// light comes in, `lamp` how much the lights give, `near` 1 close by and 0 where the small things would only flicker.
const ROOMS = `
// A building's lights are on from before the sun is down, and under a dark sky.
float vpLamps(vec4 climate) {return clamp(1. - smoothstep(.30, .90, climate.x) + .25 * (climate.y + climate.z), 0., 1.);}
float vpHash(vec2 p) {return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);}
float vpBox(float x, float half_, float soft) {return 1. - smoothstep(half_ - soft, half_ + soft, abs(x));}
vec3 vpRoom(vec3 ray, vec2 at, vec4 room, float day, float lamp, float near) {
  float inwards = max(ray.z, .02), hit = room.y / inwards;
  int face = 0;
  float level = ray.y > 0. ? (room.x - at.y) / max(ray.y, 1e-4) : at.y / max(-ray.y, 1e-4);
  if (level < hit) {hit = level; face = ray.y > 0. ? 1 : 2;}
  if (room.z > 0.) {
    float edge = (floor(at.x / room.z) + step(0., ray.x)) * room.z;
    float side = (edge - at.x) / (abs(ray.x) < 1e-4 ? 1e-4 : ray.x);
    if (side >= 0. && side < hit) {hit = side; face = 3;}
  }
  vec3 p = vec3(at + ray.xy * hit, inwards * hit);
  float soft = mix(.35, .02, near);
  vec3 c; float glow = 0.;
  if (face == 1) {
    c = vec3(.74, .73, .70);
    glow = vpBox(fract(p.z / 2.6) - .5, .045, soft * .1) * vpBox(fract(p.x / 3.2) - .5, .40, soft * .1);
  } else if (face == 2) {
    c = vec3(.47, .455, .42) * (1. - .10 * near * step(.97, fract(p.x / 1.2)) - .10 * near * step(.97, fract(p.z / 1.2)));
    glow = .10 * vpBox(fract(p.z / 2.6) - .5, .16, .1) * vpBox(fract(p.x / 3.2) - .5, .40, .1);
  } else if (face == 3) c = vec3(.66, .65, .62);
  else {
    float panel = vpHash(vec2(floor(p.x / 7.2), room.w));
    c = mix(vec3(.68, .665, .63), vec3(.50, .395, .295), step(.58, panel));
    c *= 1. - .16 * near * step(.96, fract(p.x / 1.2));
    if (room.z > 0.) c = mix(c, vec3(.33, .34, .34), step(p.y, .74) * step(.35, vpHash(vec2(floor(p.x / 1.8), room.w))));
    else {
      float cell = floor(p.x / 9.6), x = (fract(p.x / 9.6) - .5) * 9.6;
      float opening = vpBox(x, 1.7, soft) * step(p.y, 2.7);
      c = mix(c, vec3(.13, .145, .15), opening);
      // The board over an opening, and the balustrade of the gallery where the hall is two storeys high.
      glow = .62 * vpBox(x, 1.7, soft) * vpBox(p.y - 3.05, .17, soft) * step(.25, vpHash(vec2(cell, 3.)));
      c = mix(c, vec3(.80, .80, .78), step(5., room.x) * vpBox(p.y - room.x * .56, .16, soft));
    }
  }
  if (room.z <= 0.) {
    // From the back to the front: people further in, the columns, people by the glass.
    for (int k = 0; k < 3; k++) {
      float deep = k == 0 ? 4.7 : k == 1 ? 3.1 : 1.5, t = deep / inwards;
      if (t > hit) continue;
      vec2 q = at + ray.xy * t;
      if (q.y < 0. || q.y > room.x) continue;
      if (k == 1) {
        float x = (fract(q.x / 6.4) - .5) * 6.4, on = vpBox(x, .30, soft * .5);
        c = mix(c, vec3(.80, .79, .76) * (.72 + .28 * x / .30), on); glow *= 1. - on;
        if (on > .5) p.z = deep;
      } else {
        float cell = floor(q.x / 1.9), seed = vpHash(vec2(cell, room.w + float(k)));
        if (seed < .64 || near < .04) continue;
        float tall = 1.58 + .20 * vpHash(vec2(cell, 7.)), x = (fract(q.x / 1.9) - .5) * 1.9 + (seed - .82) * 2.2;
        float y = q.y / tall, wide = y > .85 ? .10 * sqrt(max(0., 1. - pow((y - .925) / .075, 2.))) : y > .82 ? .05 : y > .47 ? .215 - .10 * abs(y - .70) - .13 * smoothstep(.76, .82, y) : .15 - .05 * (.47 - y);
        float on = vpBox(x, wide, .02) * step(y, 1.) * step(.001, wide) * near;
        vec3 dress = mix(vec3(.17, .21, .27), vec3(.60, .56, .50), vpHash(vec2(cell, 11.)));
        c = mix(c, y > .86 ? vec3(.34, .24, .19) : y > .47 ? dress : vec3(.13, .14, .17), on); glow *= 1. - on;
        if (on > .5) p.z = deep;
      }
    }
  }
  float far = exp(-.17 * p.z);
  // The hall is the brightest thing in the street at night, and a room with its lights off still has the city's glow.
  return c * (day * (.13 + .62 * far) + lamp * vec3(1., .90, .77) * (room.z > 0. ? 1.02 : 1.32) + vec3(.085, .096, .125)) + glow * vec3(1., .93, .80) * (.35 + .75 * lamp);
}
// One pane: the room through its tint, and the sky on it, more the more it is looked along.
vec3 vpPane(vec3 room, vec3 n, vec3 toEye, vec3 up, vec3 sun) {
  vec3 mirrored = reflect(-toEye, n);
  float fresnel = .13 + .87 * pow(1. - max(dot(n, toEye), 0.), 4.);
  float glint = pow(max(dot(mirrored, sun), 0.), 180.) * smoothstep(.55, 1., aerodtPower()) * smoothstep(-.06, .10, dot(sun, up));
  return mix(room * vec3(.84, .93, .91), max(aerodtSky(mirrored, up, sun), vec3(.050, .060, .088)), fresnel) + glint * czm_lightColor;
}
// The building's own light with the sun taken away by as much as something stands before it.
vec3 vpShade(vec3 albedo, vec3 n, vec3 up, vec3 sun, float sunny) {
  vec3 level = up * dot(sun, up);
  return mix(aerodtSunLit(albedo, n, up, level - n * 4.), aerodtSunLit(albedo, n, up, sun), sunny) * mix(.90, 1., sunny);
}
`;
// The shade of the deck over the walls and the forecourt, and of the body behind them: the building's outline is a
// rounded rectangle or a round, so one question to its edge answers for every point of it.
const DECK_SHADE = `
float vpEdge(vec2 q, vec4 shape) {
  vec2 d = abs(q) - shape.xy + shape.z;
  return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - shape.z;
}
float vpSunny(vec3 p, vec3 sun) {
  float rise = u_vpRoof.w - p.z;
  if (u_vpRoof.w <= 0. || rise < .05 || sun.z < .02) return 1.;
  vec2 a = vec2(p.x * u_vpTurn.x - p.y * u_vpTurn.y, p.x * u_vpTurn.y + p.y * u_vpTurn.x) - u_vpTurn.zw;
  vec2 way = vec2(sun.x * u_vpTurn.x - sun.y * u_vpTurn.y, sun.x * u_vpTurn.y + sun.y * u_vpTurn.x) * rise / sun.z;
  float reach = length(way), blur = .04 + .012 * length(vec2(rise, reach));
  float open = smoothstep(-blur, blur, vpEdge(a + way, u_vpRoof));
  if (u_vpBody.w > 0. && open > 0.) {
    if (u_vpBody.z > .9 * min(u_vpBody.x, u_vpBody.y)) {
      float t = clamp(-dot(a, way) / max(dot(way, way), 1e-4), 0., 1.);
      open *= smoothstep(-blur, blur, length(a + way * t) - u_vpBody.z);
    } else {
      vec2 inv = 1. / (way + vec2(1e-5)), u = (-u_vpBody.xy - a) * inv, v = (u_vpBody.xy - a) * inv;
      vec2 low = min(u, v), high = max(u, v);
      float enter = max(low.x, low.y), leave = min(high.x, high.y);
      if (enter < leave && leave > 0. && enter < 1. && enter > -.001) open *= 1. - smoothstep(0., blur * 2., (leave - enter) * reach);
    }
  }
  return open;
}
`;

// A wall of split stone, laid in courses of 45 cm: every block a shade of its own and rough, a dark joint round it, damp at
// its foot and under the coping. Worked out in the pixel, so a wall a hundred metres long is the two triangles it was, and
// left to its own grey where the joints would be finer than the picture.
const STONEWORK = `
float vpNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(vpHash(i), vpHash(i + vec2(1., 0.)), f.x), mix(vpHash(i + vec2(0., 1.)), vpHash(i + 1.), f.x), f.y);
}
vec3 vpStone(vec3 c, vec3 p, vec3 normal) {
  if (abs(normal.z) > .7) return c * (.94 + .10 * vpNoise(p.xy * 3.));
  vec2 way = normalize(vec2(-normal.y, normal.x) + vec2(1e-5));
  vec2 at = vec2(dot(p.xy, way), p.z);
  float course = floor(at.y / .45), wide = mix(.72, 1.25, vpHash(vec2(course, 3.7)));
  float x = at.x / wide + .37 * course, block = floor(x);
  vec2 edge = vec2(min(fract(x), 1. - fract(x)) * wide, min(fract(at.y / .45), 1. - fract(at.y / .45)) * .45);
  vec2 grain = max(fwidth(at), vec2(1e-4));
  float close = 1. - smoothstep(.10, .34, max(grain.x, grain.y));
  float joint = 1. - min(smoothstep(.006, .016 + grain.x, edge.x), smoothstep(.006, .016 + grain.y, edge.y));
  float tone = vpHash(vec2(block, course)), rough = vpNoise(at * vec2(9., 11.) + tone * 40.) - .5;
  vec3 stone = c * mix(vec3(.89, .895, .91), vec3(1.07, 1.05, 1.0), tone);
  stone *= 1. + .20 * rough * (1. - smoothstep(.02, .12, max(grain.x, grain.y)));
  // Light catches the top of a split face and leaves its foot in shade.
  stone *= 1. + .10 * (fract(at.y / .45) - .5);
  stone = mix(stone, c * .66, joint * .85);
  float damp = vpNoise(vec2(at.x * .35, at.y * .22)) * .5 + vpNoise(vec2(at.x * 1.6, at.y * .12)) * .5;
  return mix(c, stone, close) * (.90 + .17 * damp);
}
`;

// The fragment shader of a building's colour geometry, in the shape Cesium's
// per-instance colour appearance expects. `lit` shades from the sun; without
// it this is Cesium's own lighting, kept so the glass marker never reaches the
// frame as transparency. `sheer` is the see-through tier: a net or a pane,
// which closes up and takes the sky as it is looked along.
// `site` is a whole building that knows its own measures (the u_vp uniforms of siteUniforms): its glass has rooms
// behind it, its deck casts a shade, and its lamps light what is under them.
export function structureFragment({lit = false, sheer = false, site = false} = {}) {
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
  // A modelled part (vertiport_kit.js) has shorter normals where less sky reaches it.
  color.rgb *= mix(0.36, 1.0, clamp(length(v_normalEC), 0.0, 1.0));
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
  if (site && !sheer) return `${SUN_SHADING}${BUILDING_FINISH}uniform vec4 u_vpClimate, u_vpHall, u_vpRoof, u_vpBody, u_vpTurn;
${ROOMS}${DECK_SHADE}${STONEWORK}${head}
  vec3 up = normalize(czm_normal * vec3(0.0, 0.0, 1.0));
  vec3 sun = normalize(czm_lightDirectionEC);
  vec3 local = (czm_inverseModelView * vec4(v_positionEC, 1.)).xyz;
  vec3 localSun = normalize((czm_inverseModelView * vec4(sun, 0.)).xyz);
  if (abs(color.a - .9375) < .02) color.rgb = vpStone(color.rgb, local, normalize((czm_inverseModelView * vec4(n, 0.)).xyz));
  // A hall and a name over a door are lit while there is still light in the sky, before the lamps of the street.
  float lights = vpLamps(u_vpClimate), dusk = max(lights, 1. - smoothstep(.62, 1., u_vpClimate.x));
  vec3 shaded = vpShade(color.rgb, n, up, sun, vpSunny(local + .04 * localSun, localSun));
  // What a lamp close by adds: a corner whose normal is longer than 1 says how much of one it has.
  shaded += color.rgb * vec3(1.08, .86, .60) * lights * (1.35 - .6 * u_vpClimate.x) * clamp(length(v_normalEC) - 1., 0., 1.5);
  if (color.a > .75) {
    out_FragColor = vec4(vpSurface(shaded, n, up, toEye, 0., u_vpClimate), 1.);
    if (abs(color.a - .875) < .025) out_FragColor.rgb = mix(shaded, color.rgb * 1.42, max(dusk, .18));
    return;
  }
  vec3 seen;
  vec2 storey = local.z < u_vpHall.y + .15 ? u_vpHall.xy : u_vpHall.zw;
  if (color.a < .5625 && local.z > storey.x - .1 && local.z < storey.y + .2) {
    vec3 normal = normalize((czm_inverseModelView * vec4(n, 0.)).xyz), look = normalize((czm_inverseModelView * vec4(-toEye, 0.)).xyz);
    vec3 along = normalize(vec3(-normal.y, normal.x, 0.));
    float round_ = step(.9 * min(u_vpRoof.x, u_vpRoof.y), u_vpRoof.z);
    float at = mix(dot(local, along), atan(local.y, local.x) * length(local.xy), round_);
    seen = vpRoom(vec3(dot(look, along), look.z, -dot(look, normal)), vec2(at, local.z - storey.x),
      vec4(storey.y - storey.x, storey.x < 1. ? 9. : 7., 0., storey.x), 1.25 * u_vpClimate.x, .34 + .62 * dusk, 1. - smoothstep(60., 420., length(v_positionEC)));
  } else seen = shaded * .5 + vec3(.05, .06, .065) * u_vpClimate.x + (color.a < .5625 ? vec3(.62, .48, .32) * lights : vec3(0.));
  out_FragColor = vec4(vpSurface(vpPane(seen, n, toEye, up, sun), n, up, toEye, 1., u_vpClimate), 1.);
}`;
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
const LIT_IMAGE_SOURCE = `${SUN_SHADING}${BUILDING_FINISH}${ROOMS}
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
  // A wall that knows its measures: what stands out from it -- the shelf of every floor, the blades, the deck -- lies
  // across it as shade, where the sun of the hour puts it.
  vec2 place = vec2(materialInput.st.x * rooms.x, materialInput.st.y * rooms.y);
  vec3 along = cross(upEC, n);
  float tall = max(rooms.w, .1), storey = floor((place.y - rooms.z) / tall), level = place.y - rooms.z - storey * tall;
  if (rooms.x > 0.) {
    float facing = dot(sun, n), sunny = 1.;
    if (facing > .01) {
      float drop = dot(sun, upEC) / facing, slide = dot(sun, along) / facing;
      sunny *= smoothstep(-.03, .05, tall - .2 - level - relief.x * drop);
      float pitch = max(relief.z, .1), gap = slide > 0. ? pitch - mod(place.x, pitch) : mod(place.x, pitch);
      sunny *= mix(1., smoothstep(-.02, .05, gap - relief.w - relief.y * abs(slide)), step(.01, relief.y));
      sunny *= smoothstep(-.12, .18, rooms.y + eave.y - place.y - eave.x * drop);
    }
    shaded = vpShade(albedo, n, upEC, sun, sunny);
  }
  float glass = clamp((1.0 - texel.a) * 2.0, 0.0, 1.0);
  // Handed over as light the surface gives off, with nothing left for the
  // camera light to add: the appearance this is drawn through adds its own
  // shading to whatever is left in diffuse.
  material.diffuse = vec3(0.0);
  material.emission = mix(shaded, aerodtGlass(shaded, n, toEye, upEC, sun), glass);
  if (glass > .01 && rooms.x > 0.) {
    float lights = vpLamps(vpClimate), bay = max(eave.z * 2., .1), cell = floor(place.x / bay);
    float busy = step(.52, vpHash(vec2(cell, storey + 3.))), away = 1. - smoothstep(60., 420., length(materialInput.positionToEyeEC));
    vec3 look = -toEye;
    vec3 seen = vpRoom(vec3(dot(look, along), dot(look, upEC), -dot(look, n)), vec2(place.x, clamp(level, 0., tall - .3)),
      vec4(tall - .28, 5.4, bay, cell + storey * 17.), 1.05 * vpClimate.x, mix(.03, .22 + .70 * lights, busy), away);
    material.emission = mix(shaded, vpPane(seen, n, toEye, upEC, sun), glass);
    material.emission = vpSurface(material.emission, n, upEC, toEye, glass, vpClimate);
  }
  return material;
}`;

const four = (C, x = 0, y = 0, z = 0, w = 0) => (C?.Cartesian4 ? new C.Cartesian4(x, y, z, w) : {x, y, z, w});
// The measures of one building for structureFragment({site: true}). `site` is what its mesh says of itself
// (vertiport_layer.js): the floor and ceiling of its hall and of the storey under the deck, the deck's outline in the
// design's own frame and the height of its underside, the body under it, and how the design is turned.
export function siteUniforms(C, {hall = [0, 0, 0, 0], roof = [0, 0, 0, 0], body = [0, 0, 0, 0], turn = [1, 0, 0, 0]} = {}) {
  return {u_vpHall: four(C, ...hall), u_vpRoof: four(C, ...roof), u_vpBody: four(C, ...body), u_vpTurn: four(C, ...turn)};
}

const registered = new WeakSet();
// Whether this Cesium can carry the material, registering it the first time.
export function litImageReady(C) {
  const cache = C?.Material?._materialCache;
  if (!cache?.addMaterial || !C.Event || !C.Cartesian2 || !C.Cartesian3) return false;
  if (!registered.has(cache)) {
    cache.addMaterial(LIT_IMAGE, {
      fabric: {type: LIT_IMAGE, uniforms: {image: C.Material.DefaultImageId, repeat: new C.Cartesian2(1, 1),
        up: new C.Cartesian3(0, 0, 1), lit: 0, vpClimate: surfaceWeather(C),
        rooms: four(C), relief: four(C), eave: four(C)}, source: LIT_IMAGE_SOURCE},
      translucent: false,
    });
    registered.add(cache);
  }
  return true;
}

// The material of one painted surface. `up` is away from the ground where the
// surface stands, in world coordinates; `lit()` answers each frame whether
// the sun is the scene's light, so a change of look is a uniform, not a rebuild. `wall` is what one elevation is made
// of (wallMeasures in vertiport_architecture.js): with it the windows have rooms and the wall the shade of its relief.
export class LitImageMaterialProperty {
  constructor(C, {image, repeat, up, lit = () => true, scene, wall = null}) {
    this.rooms = four(C, ...(wall?.rooms ?? [])); this.relief = four(C, ...(wall?.relief ?? [])); this.eave = four(C, ...(wall?.eave ?? []));
    this.image = image; this.repeat = repeat ?? new C.Cartesian2(1, 1); this.up = up; this.lit = lit;
    this.weather = surfaceWeather(C, scene);
    this.definitionChanged = new C.Event();
  }
  get isConstant() {return false;}
  getType() {return LIT_IMAGE;}
  getValue(time, result = {}) {
    result.image = this.image; result.repeat = this.repeat; result.up = this.up; result.lit = this.lit() ? 1 : 0;
    result.vpClimate = this.weather; result.rooms = this.rooms; result.relief = this.relief; result.eave = this.eave;
    return result;
  }
  equals(other) {return this === other;}
}
