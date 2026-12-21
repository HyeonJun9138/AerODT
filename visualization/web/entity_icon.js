// Visualization: the small painted glyph an entity is drawn as between "a dot"
// and "a model".
//
// A glTF model is its own primitive: its own draw call, its own shader, its own
// uniforms. Thirty of them are fine and three hundred are not, which is why the
// scene holds only a couple of dozen resident at a time. Below that the choice
// used to be a three-pixel dot, and a dot says nothing about which way an
// aircraft is pointing.
//
// A billboard sits between the two. A whole collection of them is one draw call
// whatever the count, so hundreds cost about what one costs, and a glyph turned
// to the heading reads as traffic rather than as confetti.
//
// It is a flat mark and not an attitude: it is turned by the heading alone, with
// no pitch or roll and no perspective. At the distance a billboard is chosen
// for, that is what every traffic display draws. In the 3D view it is turned in
// the world, along the aircraft's heading over the ground (headingAxis), so it
// points the way the aircraft goes whichever way the camera is turned or tilted;
// turned on the screen alone it only agreed with a camera looking north (2026-12-17).

// Painted at this many device pixels across and drawn smaller; a glyph scaled
// down reads cleanly, one scaled up does not.
export const ICON_PIXELS = 64;
// How wide the glyph is drawn on screen, before the near/far scale.
export const ICON_SIZE_PX = 18;

// The shapes, in a -1..1 box with the nose at -1 on the vertical axis, so a
// rotation of zero points up the screen and north.
const SHAPES = {
  // A delta with a notched tail: an aircraft at a glance, and still legible at
  // eight pixels where a silhouette with wings is mush.
  aircraft: [[0, -1], [0.72, 0.62], [0, 0.28], [-0.72, 0.62]],
  // A drop that runs to a point at its nose (the operator, 2026-12-17: the angular arrow read as hard and odd;
  // soft marks are the house's, DESIGN.md): round at the tail, drawn with curves (CURVES below). The corners here
  // are its outline for anything that wants a polygon.
  uam: [[0, -0.95], [0.6, 0.3], [0.3, 0.86], [-0.3, 0.86], [-0.6, 0.3]],
  // A satellite has no heading worth drawing, so it gets a mark rather than a
  // pointer: a diamond reads the same whichever way it is turned.
  satellite: [[0, -0.8], [0.8, 0], [0, 0.8], [-0.8, 0]],
};
// Kinds drawn with curves: each segment is a cubic's two handles and its end, from the nose round and back.
const CURVES = {
  uam: {start: [0, -0.95], segments: [
    [0.26, -0.58, 0.6, -0.08, 0.6, 0.3], [0.6, 0.66, 0.32, 0.9, 0, 0.9],
    [-0.32, 0.9, -0.6, 0.66, -0.6, 0.3], [-0.6, -0.08, -0.26, -0.58, 0, -0.95]]},
};
export const ICON_KINDS = Object.freeze(Object.keys(SHAPES));
// Whether the glyph means anything when it is turned. A satellite's does not.
export function turns(kind) {return kind !== 'satellite';}

// One canvas per kind, painted once and shared by every billboard of that kind.
// `createCanvas` is injected so this can be drawn and checked without a browser.
export function paintIcon(kind, colorCss, createCanvas = (w, h) => Object.assign(document.createElement('canvas'), {width: w, height: h})) {
  const points = SHAPES[kind] ?? SHAPES.aircraft;
  const canvas = createCanvas(ICON_PIXELS, ICON_PIXELS);
  const context = canvas.getContext('2d');
  const half = ICON_PIXELS / 2, radius = half * 0.86;
  context.clearRect(0, 0, ICON_PIXELS, ICON_PIXELS);
  const curve = CURVES[kind];
  const place = (x, y) => [half + x * radius, half + y * radius];
  context.beginPath();
  if (curve && context.bezierCurveTo) {
    context.moveTo(...place(...curve.start));
    for (const [ax, ay, bx, by, x, y] of curve.segments) context.bezierCurveTo(...place(ax, ay), ...place(bx, by), ...place(x, y));
  } else points.forEach(([x, y], index) => {
    const at = place(x, y);
    if (index === 0) context.moveTo(at[0], at[1]); else context.lineTo(at[0], at[1]);
  });
  context.closePath();
  context.fillStyle = colorCss;
  context.fill();
  // A dark edge, because the glyph is drawn over water, city and cloud alike and
  // a fill alone disappears into the pale ones. A curved mark carries a lighter one.
  context.lineWidth = Math.max(1.5, ICON_PIXELS / (curve ? 30 : 26));
  context.lineJoin = 'round';
  context.strokeStyle = curve ? 'rgba(8,18,26,.7)' : 'rgba(8,18,26,.85)';
  context.stroke();
  return canvas;
}

// The unit vector along a heading over the ground at a place on the Earth (Earth-fixed axes): what a mark's
// up side is pointed along in the 3D view (a Cesium billboard's `alignedAxis`). The local up is taken from the
// Earth's centre, which is within a fifth of a degree of the true one: nothing a mark can show.
export function headingAxis(position, headingDeg, result = {x: 0, y: 0, z: 0}) {
  const {x, y, z} = position, length = Math.hypot(x, y, z) || 1;
  const ux = x / length, uy = y / length, uz = z / length;
  // East is the Earth's axis crossed with up; north is up crossed with east.
  const el = Math.hypot(uy, ux) || 1, ex = -uy / el, ey = ux / el;
  const nx = -uz * ey, ny = uz * ex, nz = ux * ey - uy * ex;
  const angle = headingDeg * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  result.x = nx * c + ex * s; result.y = ny * c + ey * s; result.z = nz * c;
  return result;
}

// Cesium turns a billboard anticlockwise in screen space; a heading is degrees
// clockwise from north. The glyph is painted nose-up, so the rotation is the
// heading negated. An entity with no heading worth drawing is left square on.
export function iconRotation(kind, headingDeg) {
  if (!turns(kind) || !Number.isFinite(headingDeg) || headingDeg === 0) return 0;
  return -headingDeg * Math.PI / 180;
}
