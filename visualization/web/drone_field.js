// A drone field on the real ground: the runway with its markings and the launch pads draped on the
// terrain the map draws, and the places around it named.
// Everything is placed by latitude and longitude (site.field), so every flight family that flies
// from the field draws the same field whatever local origin its flight uses.

const ASPHALT = '#565853', MARK = '#d4d4c6', EDGE = '#c2c3b8';
const M_PER_DEG = 111320;

// Material coordinates in metres keep the aggregate fixed to the site. Fade detail
// below a pixel instead of flickering along the runway in a low approach.
const PAVEMENT = `
  float fieldHash(vec2 cell) {
    vec3 t = fract(vec3(cell.xyx) * vec3(.1031,.1030,.0973));
    t += dot(t,t.yzx+33.33);
    return fract((t.x+t.y)*t.z);
  }
  float fieldNoise(vec2 pt) {
    vec2 cell=floor(pt), uv=fract(pt);
    uv=uv*uv*(3.0-2.0*uv);
    return mix(mix(fieldHash(cell),fieldHash(cell+vec2(1.,0.)),uv.x),
               mix(fieldHash(cell+vec2(0.,1.)),fieldHash(cell+vec2(1.)),uv.x),uv.y)-.5;
  }
  vec3 pavement(vec3 paint, vec2 metres, float tread) {
    float footprint=max(length(dFdx(metres)),length(dFdy(metres)));
    float patches=fieldNoise(metres*.85)+.45*fieldNoise(metres*3.4);
    float grit=fieldNoise(metres*54.)*(1.-smoothstep(.006,.026,footprint))
              +.65*fieldNoise(metres*11.)*(1.-smoothstep(.025,.13,footprint));
    float wet=pavementLight.y*clamp(.76+patches,0.,1.);
    float day=pavementLight.x;
    vec3 color=paint*(1.+.13*patches+.21*grit-.13*tread)*(1.-.32*wet);
    color+=vec3(.05,.08,.11)*wet;
    float snow=pavementSnow*clamp(.52+.32*patches+.26*grit-.34*tread,0.,1.);
    color=mix(color,vec3(.84,.88,.91),snow);
    return clamp(color*mix(vec3(.28,.34,.43),vec3(1.),day),0.,1.);
  }`;

function pavementUniforms(C, light) {
  return {pavementLight:new C.Cartesian2(light?.tones.daylight ?? 1, light?.precipitation.rain ?? 0),
    pavementSnow:light?.precipitation.snow ?? 0};
}

// Classify the terrain once. Each fragment of that disc gets one paint colour, with
// subpixel stripes filtered across a screen pixel when seen from the pilot's low angle.
function padAppearance(C, radius, guideRadius, light) {
  const css = value => C.Color.fromCssColorString(value);
  return new C.MaterialAppearance({flat: true, translucent: false,
    material: new C.Material({fabric: {
      type: 'DroneLandingPad',
      uniforms: {padRadius: radius, guideRadius, apron: css('#28434a'), guide: css('#78dee9'), rim: css('#2e3839'), orange: css('#d58b34'),
        stripe: css('#f5dab0'), surface: css('#525a56'), lettering: css('#f1e9d3'), ...pavementUniforms(C,light)},
      source: `${PAVEMENT}
        float padCoverage(float distanceToEdge) {
          return clamp(0.5 - distanceToEdge / max(fwidth(distanceToEdge), 0.0001), 0.0, 1.0);
        }
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          vec2 p = abs(materialInput.st - 0.5) * (2.0 * (guideRadius + 0.11));
          float radialEdge = length(p) - padRadius;
          vec3 paint = rim.rgb
            + (orange.rgb - rim.rgb) * padCoverage(radialEdge)
            + (stripe.rgb - orange.rgb) * padCoverage(radialEdge + 0.16)
            + (surface.rgb - stripe.rgb) * padCoverage(radialEdge + 0.25);
          float stem = max(abs(p.x - 0.48) - 0.10, p.y - 0.80);
          float crossbar = max(p.x - 0.48, p.y - 0.09);
          paint = mix(paint, lettering.rgb, padCoverage(min(stem, crossbar)));
          if (guideRadius > padRadius) {
            float r = length(p);
            // A virtual apron around the real target. Cardinal ticks and two
            // guidance rings use the same pixel coverage as the centre paint.
            float edge = r - guideRadius;
            float marks = max(min(p.x, p.y) - 0.13, abs(edge + 0.61) - 0.38);
            float ring = min(abs(edge + 0.12) - 0.08, abs(edge + 0.38) - 0.035);
            vec3 surround = mix(apron.rgb, guide.rgb, padCoverage(min(ring, marks)));
            paint = mix(surround, paint, padCoverage(radialEdge - 0.11));
          }
          czm_material material = czm_getDefaultMaterial(materialInput);
          vec2 metres = (materialInput.st - 0.5) * (2.0 * (guideRadius + 0.11));
          material.diffuse = czm_gammaCorrect(pavement(paint, metres, 0.));
          return material;
        }`,
    }}),
  });
}

// Where the runway's paint is, in metres. One list for the rectangles below and for the surface that
// draws them.
export const RUNWAY_PAINT = Object.freeze({
  edgeInsetM: .45, edgeHalfM: .08, edgeEndM: 1,                     // a line down each side
  dashFirstM: 6, dashEveryM: 11, dashLongM: 4.2, dashHalfM: .125, dashStopM: 7,   // the centre line
  barAtM: 1.6, barHalfM: .15, barInsetM: 1,                         // a bar across each end
});

// The runway as one surface that works out its own paint. The lines used to be polygons of their own
// laid over the asphalt, each pixel either line or not. From the pilot's eye they are thinner than a
// pixel (the 16 cm side line at 15 m is one pixel high, the far one a quarter of that), so which
// pixels caught them changed with every small turn of the view: the far line a scatter of dashes,
// the near one a row of steps, and all of it crawling (2026-11-21 user report). Here every pixel is
// painted by how much of it each marking covers, so a line too thin to fill a pixel is a fainter
// line, the same from one frame to the next. The paint is mixed as light, not as stored colour, or
// a quarter-covered pixel of white would come out far darker than a quarter of the way to white.
function runwayAppearance(C, {length, width, heading, extentM}) {
  const css = value => C.Color.fromCssColorString(value);
  const p = RUNWAY_PAINT, h = heading * Math.PI / 180, f = value => value.toFixed(3);
  // The last dash ends here: the same count the rectangles make.
  const dashes = Math.max(0, Math.ceil((length - p.dashStopM - p.dashFirstM) / p.dashEveryM));
  return new C.MaterialAppearance({flat: true, translucent: false,
    material: new C.Material({fabric: {
      type: 'DroneRunway',
      uniforms: {extentM: new C.Cartesian2(...extentM), axisEN: new C.Cartesian2(Math.sin(h), Math.cos(h)),
        sizeM: new C.Cartesian2(length, width), dashEndM: p.dashFirstM + (dashes - 1) * p.dashEveryM + p.dashLongM,
        asphalt: css(ASPHALT), edgePaint: css(EDGE), markPaint: css(MARK), ...pavementUniforms(C)},
      source: `${PAVEMENT}
        // The share of a pixel's footprint (pixel metres wide, centred on at) lying between low and high.
        float runwaySpan(float at, float low, float high, float pixel) {
          float wide = max(pixel, 0.0001);
          return clamp((min(high, at + 0.5 * wide) - max(low, at - 0.5 * wide)) / wide, 0.0, 1.0);
        }
        vec3 runwayLight(vec3 stored) { return pow(stored, vec3(2.2)); }
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          // East and north of the runway's middle (the surface's own square is its bounds, north up),
          // then along the runway from its start and to the right of its centre line.
          vec2 en = (materialInput.st - 0.5) * extentM;
          float along = dot(en, axisEN) + 0.5 * sizeM.x;
          float right = en.x * axisEN.y - en.y * axisEN.x;
          float alongPixel = fwidth(along), rightPixel = fwidth(right);
          float side = sizeM.y * 0.5 - ${f(p.edgeInsetM)};
          float edge = runwaySpan(abs(right), side - ${f(p.edgeHalfM)}, side + ${f(p.edgeHalfM)}, rightPixel)
            * runwaySpan(along, ${f(p.edgeEndM)}, sizeM.x - ${f(p.edgeEndM)}, alongPixel);
          // The centre line repeats: this pixel may reach into the dash before or after its own.
          float turn = mod(along - ${f(p.dashFirstM)}, ${f(p.dashEveryM)});
          float dash = runwaySpan(turn, 0.0, ${f(p.dashLongM)}, alongPixel)
            + runwaySpan(turn - ${f(p.dashEveryM)}, 0.0, ${f(p.dashLongM)}, alongPixel)
            + runwaySpan(turn + ${f(p.dashEveryM)}, 0.0, ${f(p.dashLongM)}, alongPixel);
          // Seen so flat that a pixel holds several dashes, it is their share of the line.
          dash = mix(min(dash, 1.0), ${f(p.dashLongM / p.dashEveryM)}, smoothstep(${f(p.dashEveryM)}, ${f(2 * p.dashEveryM)}, alongPixel));
          float centre = dash * runwaySpan(right, -${f(p.dashHalfM)}, ${f(p.dashHalfM)}, rightPixel)
            * runwaySpan(along, ${f(p.dashFirstM)}, dashEndM, alongPixel);
          float bars = (runwaySpan(along, ${f(p.barAtM - p.barHalfM)}, ${f(p.barAtM + p.barHalfM)}, alongPixel)
            + runwaySpan(along, sizeM.x - ${f(p.barAtM + p.barHalfM)}, sizeM.x - ${f(p.barAtM - p.barHalfM)}, alongPixel))
            * runwaySpan(right, ${f(p.barInsetM)} - sizeM.y * 0.5, sizeM.y * 0.5 - ${f(p.barInsetM)}, rightPixel);
          vec3 light = mix(runwayLight(asphalt.rgb), runwayLight(edgePaint.rgb), edge);
          light = mix(light, runwayLight(markPaint.rgb), clamp(centre + bars, 0.0, 1.0));
          czm_material material = czm_getDefaultMaterial(materialInput);
          float track = (1. - smoothstep(.08,.44,abs(abs(right)-.69))) *
                        smoothstep(3.,20.,min(along,sizeM.x-along)) * (1.-smoothstep(.15,.8,rightPixel));
          material.diffuse = czm_gammaCorrect(pavement(pow(light, vec3(1.0 / 2.2)),vec2(right,along),track));
          return material;
        }`,
    }}),
  });
}

// North and east metres of (lat, lon) from (lat0, lon0) on a local flat earth.
export function northEast([lat, lon], [lat0, lon0]) {
  return [(lat - lat0) * M_PER_DEG, (lon - lon0) * M_PER_DEG * Math.cos(lat0 * Math.PI / 180)];
}

// The runway's direction (degrees from north) and length from its two ends.
export function runwayAxis(runway) {
  const [n, e] = northEast(runway.end, runway.start);
  return {heading: (Math.atan2(e, n) * 180 / Math.PI + 360) % 360, length: Math.hypot(n, e)};
}

// Rectangles on the ground as [along0, along1, right0, right1] in metres of a frame at `start`
// turned to `heading`; returned as corner [lat, lon] rings.
export function runwayRectangles(runway) {
  const {heading, length} = runwayAxis(runway);
  const width = runway.width_m;
  const h = heading * Math.PI / 180, [lat0, lon0] = runway.start;
  const ll = (along, right) => {
    const n = along * Math.cos(h) - right * Math.sin(h), e = along * Math.sin(h) + right * Math.cos(h);
    return [lat0 + n / M_PER_DEG, lon0 + e / (M_PER_DEG * Math.cos(lat0 * Math.PI / 180))];
  };
  const box = (a0, a1, r0, r1) => [ll(a0, r0), ll(a1, r0), ll(a1, r1), ll(a0, r1)];
  const p = RUNWAY_PAINT;
  const out = {asphalt: [box(0, length, -width / 2, width / 2)], marks: []};
  for (const side of [-1, 1]) {
    const edge = side * (width / 2 - p.edgeInsetM);
    out.marks.push({color: EDGE, ring: box(p.edgeEndM, length - p.edgeEndM, edge - p.edgeHalfM, edge + p.edgeHalfM)});
  }
  for (let along = p.dashFirstM; along < length - p.dashStopM; along += p.dashEveryM)
    out.marks.push({color: MARK, ring: box(along, along + p.dashLongM, -p.dashHalfM, p.dashHalfM)});
  for (const along of [p.barAtM, length - p.barAtM])
    out.marks.push({color: MARK, ring: box(along - p.barHalfM, along + p.barHalfM, -width / 2 + p.barInsetM, width / 2 - p.barInsetM)});
  return out;
}

export function mountDroneField(C, viewer, site, {labels = true} = {}) {
  const field = site.field ?? {};
  const scene = viewer.scene;
  const mounted = [], entities = [];
  let light;
  const ring = points => points.map(([lat, lon]) => C.Cartesian3.fromDegrees(lon, lat));
  const drape = (instances, appearance) => {
    mounted.push(scene.groundPrimitives.add(new C.GroundPrimitive({
      geometryInstances: instances, classificationType: C.ClassificationType.TERRAIN, allowPicking: false,
      appearance,
    })));
  };
  if (field.runway) {
    // One surface for the asphalt and everything painted on it (runwayAppearance).
    const runway = field.runway, {heading, length} = runwayAxis(runway), [outline] = runwayRectangles(runway).asphalt;
    // The surface's own square is the outline's bounds, north up: how far that is east and north.
    const lats = outline.map(([lat]) => lat), lons = outline.map(([, lon]) => lon);
    const extentM = [(Math.max(...lons) - Math.min(...lons)) * M_PER_DEG * Math.cos(runway.start[0] * Math.PI / 180),
      (Math.max(...lats) - Math.min(...lats)) * M_PER_DEG];
    const geometry = new C.PolygonGeometry({polygonHierarchy: new C.PolygonHierarchy(ring(outline)),
      vertexFormat: C.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat});
    drape([new C.GeometryInstance({geometry})], runwayAppearance(C, {length, width: runway.width_m, heading, extentM}));
  }
  // A full-size practice aircraft extends well beyond the model-drone target.
  // Keep its centre and radius intact. The optional visual guide ends short
  // of the runway and shares the pad's ground classification in each viewer.
  const pads = field.pads ?? [];
  let practice = false;
  const paintPad = (pad, extend) => {
    const [lat, lon] = pad.at;
    let radius = pad.radius_m;
    if (extend && field.runway) {
      const h = runwayAxis(field.runway).heading * Math.PI / 180;
      const [n, e] = northEast(pad.at, field.runway.start);
      const gap = Math.abs(e * Math.cos(h) - n * Math.sin(h)) - field.runway.width_m / 2;
      radius = Math.max(radius, Math.min(gap - .45, radius * 2.1));
    }
    const geometry = new C.CircleGeometry({center: C.Cartesian3.fromDegrees(lon, lat), radius: radius + .11,
      vertexFormat: C.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat});
    drape([new C.GeometryInstance({geometry})], padAppearance(C, pad.radius_m, radius, light));
  };
  for (const pad of pads) paintPad(pad, false);
  // No structures are stood on a field. The pilots' shelters used to be a slab on four thin posts each: beside a
  // full-size aircraft they read as a bare frame, the posts showing above the roof (2026-12-16 user report).
  if (labels) {
    for (const place of field.landmarks ?? []) {
      entities.push(viewer.entities.add({
        position: C.Cartesian3.fromDegrees(place.at[1], place.at[0], place.height_m ?? 2),
        label: {text: place.label, font: '600 14px sans-serif', fillColor: C.Color.fromCssColorString('#f0eee4'),
          outlineColor: C.Color.fromCssColorString('#29352f'), outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE,
          heightReference: C.HeightReference.RELATIVE_TO_GROUND, verticalOrigin: C.VerticalOrigin.BOTTOM,
          distanceDisplayCondition: new C.DistanceDisplayCondition(30, 2500),
          scaleByDistance: new C.NearFarScalar(150, 1, 2500, .7)},
      }));
    }
  }
  return {
    get ready() { return mounted.every(primitive => primitive.ready); },
    setLight(parameters) {
      light = parameters;
      for (const primitive of mounted) {
        Object.assign(primitive.appearance.material.uniforms, pavementUniforms(C, light));
      }
    },
    practiceGuide(show) {
      if (practice === show || pads.length !== 1 || !field.runway || !mounted.length) return;
      practice = show;
      scene.groundPrimitives.remove(mounted.pop());
      paintPad(pads[0], show);
    },
    // The field has no modelled buildings for photo-textured ones to replace.
    showBuildings() {},
    destroy() {
      for (const primitive of mounted.splice(0)) scene.groundPrimitives.remove(primitive);
      for (const entity of entities.splice(0)) viewer.entities.remove(entity);
    },
  };
}
